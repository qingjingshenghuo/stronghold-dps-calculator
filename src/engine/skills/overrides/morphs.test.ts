import { expect, it } from 'vitest';
import { calculate } from '../../calc.ts';
import type { CalcInput } from '../../types.ts';
import { expectedSleeps } from './char_4152_morphs.ts';

// 莫菲丝手算：精锐阶为精二60（567+108×59/89）加低语时光3级攻击+60；普通阶为精二1级 567。攻击间隔1.6秒。
const elite = 567 + 108 * 59 / 89 + 60;
const ghostHp = 1494 + (1800 - 1494) * 59 / 89;
const input: CalcInput = { charId: 'char_4152_morphs', tier: 'b', skillId: 'skchr_morphs_3',
  bossId: 'boss_1', modeId: 'mode_single_10', equips: [], bonds: [], durationSec: 180 };
const arts = (attack: number, res: number) => attack * (1 - res / 100);

it('一技能：单 Boss 没有卡尔顿，7秒起每11秒一次5倍法伤，不打断普攻', () => {
  const result = calculate({ ...input, skillId: 'skchr_morphs_1' });
  const normal = arts(elite, 25) / 1.6;
  expect(result.normal.dps).toBeCloseTo(normal, 8);
  expect(result.skill!.components).toHaveLength(1);
  expect(result.skill!.components[0]!.perHit).toBeCloseTo(arts(elite * 5, 25), 8);
  // 初始技力4、消耗11：7、18、…、172秒共16次。
  expect(result.totalDamage.value).toBeCloseTo(180 * normal + 16 * arts(elite * 5, 25), 6);
});

// 按断点逐段积分：rate 在每段内为常数，取段中点。
const piecewise = (end: number, cuts: number[], rate: (t: number) => number) => {
  const points = [...new Set([0, end, ...cuts.filter(t => t > 0 && t < end)])].sort((x, y) => x - y);
  return points.slice(1).reduce((sum, t, i) => sum + rate((t + points[i]!) / 2) * (t - points[i]!), 0);
};
// 三技能第7秒开技；第 j 次击倒在 7 + j·gap，之后每 0.1 秒一跳、每跳 +1 层圆舞曲。
const crashTicks = (gap: number, cap: number) => Array.from({ length: cap }, (_, i) => 7 + (Math.floor(i / 5) + 1) * gap + (i % 5 + 1) / 10);
const stacksAt = (ticks: number[]) => (t: number) => ticks.filter(x => x <= t).length;
const same = (actual: number, expected: number) => expect(Math.abs(actual / expected - 1)).toBeLessThan(1e-9);

it('三技能：溅射两下击倒卡尔顿，撞击5跳；圆舞曲每跳+1层，15层封顶', () => {
  const result = calculate({ ...input, durationSec: 30 });
  const boosted = elite * 2.3;
  // 溅射 1.05×1606.77=1687.1 < 卡尔顿生命 1696.85，两次攻击才击倒一次。
  expect(boosted * 1.05).toBeLessThan(ghostHp);
  const skill = (pen: number) => arts(boosted * 2, 25 - pen) / 1.6 + arts(boosted * .15, 25 - pen) * 5 / 3.2;
  const crash = result.skill!.components.find(c => c.label === '卡尔顿撞击')!;
  expect(crash.hitsPerSec).toBeCloseTo(5 / 3.2, 10);
  expect(crash.perHit).toBeCloseTo(arts(boosted * .15, 25), 8);
  // 初始技力30、消耗37：第7秒开技。击倒在 10.2、13.4、16.6 秒，各带来 5 跳（每层无视1法抗）。
  const ticks = crashTicks(3.2, 15), stacks = stacksAt(ticks);
  expect(ticks.at(-1)).toBeCloseTo(17.1, 10);
  same(result.totalDamage.value, piecewise(30, [7, ...ticks], t => t < 7 ? arts(elite, 25) / 1.6 : skill(stacks(t))));
});

it('三技能满潜精二60：一次溅射即击倒，撞击每跳19%，圆舞曲18层×1.2，技能结束后普攻保留穿透', () => {
  const result = calculate({ ...input, potential: 5, cultivation: 2060, durationSec: 60 });
  const atk = (elite + 27) * 1.1, boosted = atk * 2.3;
  expect(boosted * 1.05).toBeGreaterThan(ghostHp);
  const skill = (stacks: number) => arts(boosted * 2, 25 - 1.2 * stacks) / 1.6 + arts(boosted * .19, 25 - 1.2 * stacks) * 5 / 1.6;
  // 击倒在 7+1.6k 秒，第 18 跳在 13.4+0.3=13.7 秒封顶。技能 32 秒到第39秒，此后普攻带 21.6 点法穿。
  const ticks = crashTicks(1.6, 18), stacks = stacksAt(ticks);
  expect(ticks.at(-1)).toBeCloseTo(13.7, 10);
  same(result.totalDamage.value, piecewise(60, [7, 39, ...ticks], t => t < 7 ? arts(atk, 25) / 1.6
    : t < 39 ? skill(stacks(t)) : arts(atk, 25 - 21.6) / 1.6));
});

it('三技能对鳍：卡尔顿阻挡 Boss，模组倍率1.15，卡尔顿每秒攻击并叠层', () => {
  const result = calculate({ ...input, bossId: 'boss_13', durationSec: 9 });
  const boosted = elite * 2.3, ghostAtk = 123 + (150 - 123) * 59 / 89;
  const ghost = result.skill!.components.find(c => c.source === 'token:token_10073_morphs_ghost')!;
  expect(ghost.perHit).toBeCloseTo(arts(ghostAtk, 30), 8);
  expect(ghost.hitsPerSec).toBeCloseTo(1, 10);
  // 第7秒开技，第8、9秒卡尔顿攻击各+1层。撞击伤害按「每 2 次攻击 5 跳」的平均速率从开技起计；
  // 撞击带来的圆舞曲层数从第一次击倒（10.2 秒）起才增加，9 秒窗口内只有卡尔顿攻击的层数。
  const skill = (stacks: number) => arts(boosted * 2 * 1.15, 30 - stacks) / 1.6 + arts(boosted * .15 * 1.15, 30 - stacks) * 5 / 3.2 + arts(ghostAtk, 30);
  const total = 7 * arts(elite, 30) / 1.6 + skill(0) + skill(1);
  expect(result.totalDamage.value).toBeCloseTo(total, 6);
  // 未开阻挡时卡尔顿不能阻挡鳍：没有模组倍率和卡尔顿攻击。
  const shield = calculate({ ...input, bossId: 'boss_13', durationSec: 9, bossMechanics: { unblocked_shield: true } });
  expect(shield.skill!.components.some(c => c.source.startsWith('token:'))).toBe(false);
});

it('五阶自选三技能：模组1级仍有1.15特性，天赋2按基础10%与0.8法穿', () => {
  const result = calculate({ ...input, diyShopLevel: 5, durationSec: 60 });
  const atk = 567 + 108 * 59 / 89 + 40, boosted = atk * 2.3;
  const crash = result.skill!.components.find(c => c.label === '卡尔顿撞击')!;
  expect(crash.perHit).toBeCloseTo(arts(boosted * .1, 25), 8);
  expect(crash.hitsPerSec).toBeCloseTo(5 / 3.2, 10);
  expect(result.normal.dps).toBeCloseTo(arts(atk, 25) / 1.6, 8);
});

it('二技能：免疫沉睡的 Boss 只加攻加攻速；矩兽入睡 6 秒后才有惊醒伤害，卡尔顿出现后叠层', () => {
  const plain = calculate({ ...input, skillId: 'skchr_morphs_2' });
  const T = Math.round(1.6 / 1.66 * 30) / 30;
  expect(plain.skill!.components).toHaveLength(1);
  expect(plain.skill!.components[0]!.perHit).toBeCloseTo(arts(elite * 2.77, 25), 8);
  expect(plain.skill!.stats.attackInterval).toBeCloseTo(T, 10);

  // 矩兽：法抗10、明力 ×0.8。第15秒开技；卡尔顿在首次入睡的期望时刻 15 + T×0.8/0.2 出现，
  // 之后每秒攻击一次（卡尔顿自身面板），每次给莫菲丝 +1 层、每层 1 法穿。
  // 惊醒在入睡 6 秒后：首轮期望 W 次（逐次判定 4.516，100 万次蒙特卡洛 4.513），均匀摊在 [21, 57) 秒，每次 300% 技能期攻击力。
  const beast = { ...input, skillId: 'skchr_morphs_2', bossId: 'boss_17' };
  const m = (attack: number, pen = 0) => arts(attack, Math.max(0, 10 - pen)) * .8; // 法穿不会把法抗压到 0 以下
  const ghostAtk = 123 + 27 * 59 / 89, spawn = 15 + T * 4, W = expectedSleeps(36, T, .2, 6, 1, null);
  expect(W).toBeCloseTo(4.516, 3);
  const rate = (t: number) => {
    if (t < 15) return m(elite) / 1.6;
    const stacks = t < spawn ? 0 : Math.min(15, Math.floor(t - spawn));
    // 技能 36 秒到第 51 秒；惊醒延续到第 57 秒，仍按技能期攻击力结算。
    const own = t < 51 ? m(elite * 2.77, stacks) / T : m(elite, stacks) / 1.6;
    return own + (t >= spawn ? m(ghostAtk) : 0) + (t >= 21 && t < 57 ? m(elite * 2.77 * 3, stacks) * W / 36 : 0);
  };
  const window = (end: number) => {
    const cuts = [0, 15, spawn, 21, 51, 57, end, ...Array.from({ length: 15 }, (_, k) => spawn + k + 1)].filter(t => t <= end).sort((x, y) => x - y);
    return cuts.slice(1).reduce((sum, t, i) => sum + rate((t + cuts[i]!) / 2) * (t - cuts[i]!), 0);
  };
  for (const end of [16, 21, 30, 51, 57, 80]) {
    const total = calculate({ ...beast, durationSec: end }).totalDamage.value;
    expect(Math.abs(total / window(end) - 1), String(end)).toBeLessThan(1e-9);
  }
  // 16 秒窗口：开技 1 秒，还没有惊醒，也没有卡尔顿。
  expect(window(16)).toBeCloseTo(15 * m(elite) / 1.6 + m(elite * 2.77) / T, 6);
});

it('本体攻击触发按攻击计的盟约；撞击每跳也触发奥术附伤与骨刺刀', () => {
  // 变形同构体 + 伊比利亚骨刺刀 → 获得【伊比利亚】：普攻与技能攻击都挂持续法伤。
  const iberia = calculate({ ...input, equips: ['chess_item_6_03_e_a', 'chess_item_3_14_e_a'],
    bonds: [{ bondId: 'iberiaShip', stacks: 10, activeChars: 6 }], durationSec: 30 });
  for (const part of [iberia.normal, iberia.skill!]) expect(part.components.some(c => c.source === 'bond:iberiaShip:dot' && c.dps > 0)).toBe(true);
  // 变形同构体 + 奥术法阵 → 获得【奥术】：每秒奥术次数 = 本体命中 1/1.6 + 撞击 5 跳 / 3.2 秒。
  const arcane = calculate({ ...input, equips: ['chess_item_6_03_e_a', 'chess_item_3_07_e_a'],
    bonds: [{ bondId: 'arcaneShip', stacks: 10, activeChars: 2 }], durationSec: 30 });
  const procs = arcane.skill!.components.filter(c => c.source === 'bond:arcaneShip').reduce((n, c) => n + c.hitsPerSec, 0);
  expect(procs).toBeCloseTo(1 / 1.6 + 5 / 3.2, 10);
  // 进阶伊比利亚骨刺刀「每次造成伤害时」额外 2 段 25% 法伤：撞击每跳是普通伤害（无持续伤害标记），同样触发。
  const knife = calculate({ ...input, equips: ['chess_item_3_14_e_b'], durationSec: 30 });
  const extra = knife.skill!.components.filter(c => c.source === 'equip:chess_item_3_14_e_b');
  expect(extra.reduce((n, c) => n + c.hitsPerSec, 0)).toBeCloseTo(2 / 1.6 + 2 * 5 / 3.2, 10);
  for (const c of extra) expect(c.perHit).toBeCloseTo(arts(elite * 2.3 * .25, 25), 8);
});

it('二技能对矩兽：180 秒之后的各轮与窗口内各轮总伤相同（击杀用时按同一循环）', () => {
  const beast = { ...input, skillId: 'skchr_morphs_2', bossId: 'boss_17' };
  const total = (end: number) => calculate({ ...beast, durationSec: end }).totalDamage.value;
  // 第15秒起每 36+33=69 秒一轮。首轮还要叠圆舞曲、卡尔顿首次出现，此后各轮相同。
  const cycle = (k: number) => total(15 + 69 * (k + 1)) - total(15 + 69 * k);
  for (const k of [2, 3, 4, 5]) same(cycle(k), cycle(1));
  const result = calculate(beast);
  expect(total(result.killTimeSec)).toBeCloseTo(596700, 0);
});

it('一技能不是攻击动作：动能轰击弩叠满后也不追加攻击溅射', () => {
  const bow = { ...input, skillId: 'skchr_morphs_1', equips: ['chess_item_6_08_e_a'] };
  const burst = (t: number) => calculate({ ...bow, durationSec: t + 1e-6 }).totalDamage.value - calculate({ ...bow, durationSec: t - 1e-6 }).totalDamage.value;
  // 第7秒弩未叠满，第117秒已叠满：两次瞬发伤害相同（差值只来自 2 微秒内的普攻）。
  expect(Math.abs(burst(117) - burst(7))).toBeLessThan(.01);
});

it('噩梦中受到 40% 最大生命的伤害会提前惊醒：高输出配置下噩梦短于 6 秒', () => {
  const big = calculate({ ...input, skillId: 'skchr_morphs_2', bossId: 'boss_17',
    equips: ['chess_item_6_10_e_a', 'chess_item_6_12_e_a'], bonds: [{ bondId: 'victoriaShip', stacks: 999, activeChars: 6 }] });
  const plain = calculate({ ...input, skillId: 'skchr_morphs_2', bossId: 'boss_17' });
  const seconds = (r: typeof big) => Number(r.notes.find(n => n.includes('噩梦'))!.match(/本配置约 ([\d.]+) 秒/)![1]);
  expect(seconds(plain)).toBe(6);
  expect(seconds(big)).toBeLessThan(6);
});

it('极高攻速时同一目标的撞击持续伤害被下一次击倒刷新，每秒不超过 10 跳', () => {
  // 手动攻速 +500：技能攻击间隔 1.6/6 ≈ 0.2667 秒，一次溅射即击倒；刷新前只跳 0.1、0.2 秒两次。
  const fast = calculate({ ...input, potential: 5, cultivation: 2060, flatAttackSpeed: 500, durationSec: 30 });
  const crash = fast.skill!.components.find(c => c.label === '卡尔顿撞击')!;
  const T = fast.skill!.stats.attackInterval;
  expect(T).toBeCloseTo(8 / 30, 10);
  expect(crash.hitsPerSec).toBeCloseTo(2 / T, 10);
  expect(crash.hitsPerSec).toBeLessThanOrEqual(10);
});

it('期望入睡次数的边界：必定入睡时每 6 秒一次；概率为 0 时没有', () => {
  // p=1：清醒后的第一次伤害就入睡，0、6、…、30 秒共 6 次（卡尔顿在不在场都一样）。
  expect(expectedSleeps(36, 1, 1, 6, 1, null)).toBeCloseTo(6, 12);
  expect(expectedSleeps(36, 1, 1, 6, 1, 1)).toBeCloseTo(6, 12);
  // 间隔 7 秒的攻击：0、7、14、21、28、35 秒各一次。
  expect(expectedSleeps(36, 7, 1, 6, 100, null)).toBeCloseTo(6, 12);
  expect(expectedSleeps(36, 1, 0, 6, 1, 1)).toBe(0);
});
