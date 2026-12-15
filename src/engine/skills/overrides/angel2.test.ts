import { expect, it } from 'vitest';
import { calculate } from '../../calc.ts';
import type { CalcInput } from '../../types.ts';

// 新约能天使手算：精锐阶为精二60（587+121×59/89）加 GEE-X 3级攻击 +65；普通阶为精二1级 587。攻击间隔1.3秒。
// 天赋2「铳弹协约」：携带弹药类技能、隐藏势力拉特兰 → +9%×2 = +18%（百分比区）。
const elite = 587 + 121 * 59 / 89 + 65;
const input: CalcInput = { charId: 'char_1041_angel2', tier: 'b', skillId: 'skchr_angel2_3',
  bossId: 'boss_17', modeId: 'mode_single_10', equips: [], bonds: [], durationSec: 180 };
// 矩兽：防御 1000，明力 ×0.8。物理伤害 = max(5%A, A − 防御)。
const beast = (attack: number) => Math.max(.05 * attack, attack - 1000) * .8;
const same = (actual: number, expected: number) => expect(Math.abs(actual / expected - 1)).toBeLessThan(1e-9);

it('天赋2给自己 +18% 攻击力；普攻按 1.3 秒间隔', () => {
  const result = calculate(input);
  expect(result.normal.stats.atk).toBeCloseTo(elite * 1.18, 8);
  expect(result.normal.dps).toBeCloseTo(beast(elite * 1.18) / 1.3, 8);
  // 3 潜起天赋2为 +13%×2。
  expect(calculate({ ...input, potential: 2 }).normal.stats.atk).toBeCloseTo(elite * 1.26, 8);
});

it('三技能：5×135% 连击，每次攻击消耗 5 发、做 5 次 35% 轰炸判定；开技炮击投递坐标一次', () => {
  const result = calculate({ ...input, durationSec: 30 });
  const atk = elite * 1.38;
  const [hit, bomb, cannon] = result.skill!.components;
  expect(hit!.perHit).toBeCloseTo(beast(atk * 1.35), 8);
  expect(hit!.hitsPerSec).toBeCloseTo(5 / 1.3, 10);
  expect(bomb!.perHit).toBeCloseTo(beast(atk * 1.85), 8);
  expect(bomb!.hitsPerSec).toBeCloseTo(5 * .35 / 1.3, 10);
  expect(cannon!.perHit).toBeCloseTo(beast(atk * 2.5), 8);
  // 初始技力 25、消耗 35；满血时模组 +0.25/秒 → 第 8 秒开技。10 次攻击共 13 秒。
  const normal = beast(elite * 1.18) / 1.3;
  const skill = beast(atk * 1.35) * 5 / 1.3 + beast(atk * 1.85) * 5 * .35 / 1.3;
  same(result.totalDamage.value, 8 * normal + 13 * skill + beast(atk * 2.5) + 9 * normal);
});

it('模组特性：结束时生命满，80% 以上持续约 18.7 秒，之后技力回到 1/秒；坐标 70 秒后才在场', () => {
  const total = (end: number) => calculate({ ...input, durationSec: end }).totalDamage.value;
  const atk = elite * 1.38, normal = beast(elite * 1.18) / 1.3;
  const skill = beast(atk * 1.35) * 5 / 1.3 + beast(atk * 1.85) * 5 * .35 / 1.3;
  // 技能第 0、1.3…11.7 秒攻击，每次回复 30% 生命；结束于第 21 秒时生命 = 100% − 1.3%。
  // 生命高于 80% 再持续 18.7 秒 → 技力 18.7×1.25 = 23.375，余下 11.625 按 1/秒 → 第 21+30.325 秒开技。
  const second = 21 + 18.7 + (35 - 18.7 * 1.25);
  // 第二次开技时坐标在第 21 秒收回、70 秒冷却未满，不炮击。
  const window = second + 5;
  same(total(window), 8 * normal + 13 * skill + beast(atk * 2.5) + (second - 21) * normal + 5 * skill);
});

it('普通阶没有模组：第 13 秒开三技能（初始 22、消耗 35）', () => {
  const result = calculate({ ...input, tier: 'a', durationSec: 20 });
  const atk = 587 * 1.33, normal = beast(587 * 1.18) / 1.3;
  // 普通阶 L4：攻击 +15%、5×115%；天赋1 25% / 150%。
  const skill = beast(atk * 1.15) * 5 / 1.3 + beast(atk * 1.5) * 5 * .25 / 1.3;
  same(result.totalDamage.value, 13 * normal + beast(atk * 2.5) + 7 * skill);
});

it('二技能：偷取 70 攻速、基础间隔 1.3−0.7 秒、弹药 35+5 发，每发一次 35% 轰炸判定', () => {
  const result = calculate({ ...input, skillId: 'skchr_angel2_2', durationSec: 30 });
  const T = Math.round(.6 / 1.7 * 30) / 30;
  const atk = elite * 1.18;
  expect(result.skill!.stats.attackInterval).toBeCloseTo(T, 10);
  const skill = beast(atk * 2.7) / T + beast(atk * 1.85) * .35 / T;
  same(result.skill!.dps, skill);
  // 初始 23、消耗 30：满血 1.25/秒 → 第 5.6 秒开技；40 发打完用 40T 秒。
  const normal = beast(atk) / 1.3;
  same(result.totalDamage.value, 5.6 * normal + 40 * T * skill + (30 - 5.6 - 40 * T) * normal);
});

it('二技能偷取的攻速按最终加算：可靠怀表 −25% 只打折自身攻速，100×0.75+70 = 145，间隔 12 帧', () => {
  const result = calculate({ ...input, skillId: 'skchr_angel2_2', equips: ['chess_item_4_11_e_a'] });
  expect(result.skill!.stats.attackSpeed).toBeCloseTo(145, 10);
  expect(result.skill!.stats.attackInterval).toBeCloseTo(Math.round(.6 / 1.45 * 30) / 30, 10);
});

it('二技能普攻（缓存攻击力）与天赋轰炸是预计算伤害：双模机械臂不转弱点，仍按物理结算', () => {
  const result = calculate({ ...input, skillId: 'skchr_angel2_2', equips: ['chess_item_5_01_e_a'] });
  // 普通双模机械臂攻击力 +30%：732.21 × (1 + 0.18 + 0.30)。
  const atk = elite * 1.48;
  const [hit, bomb] = result.skill!.components;
  expect(hit!.damageType).toBe('physical');
  expect(hit!.perHit).toBeCloseTo(beast(atk * 2.7), 8);
  expect(bomb!.damageType).toBe('physical');
  expect(bomb!.perHit).toBeCloseTo(beast(atk * 1.85), 8);
});

it('三技能击杀用时：每轮 13 + 30.325 秒，坐标结束后 70 秒再部署 → 每隔一轮炮击', () => {
  const atk = elite * 1.38, normal = beast(elite * 1.18) / 1.3;
  const skill = beast(atk * 1.35) * 5 / 1.3 + beast(atk * 1.85) * 5 * .35 / 1.3, cannon = beast(atk * 2.5);
  // 逐轮累计伤害，找到达到矩兽规程 10 生命 596700 的时刻。
  let time = 8, dealt = 8 * normal, kill = NaN;
  for (let n = 0; Number.isNaN(kill); n++) {
    if (n % 2 === 0) dealt += cannon;
    if (dealt + 13 * skill >= 596700) { kill = time + (596700 - dealt) / skill; break; }
    dealt += 13 * skill; time += 13;
    if (dealt + 30.325 * normal >= 596700) { kill = time + (596700 - dealt) / normal; break; }
    dealt += 30.325 * normal; time += 30.325;
  }
  expect(calculate(input).killTimeSec).toBeCloseTo(kill, 6);
});

it('攻速随时间变化（灵巧涡轮手套）与迅捷回技：代表时间轴不随重建时刻改变', () => {
  // 两个数值均由独立的逐轮推进手算得到：手套每秒 +3 攻速至 20 层、手动 +100 攻速；
  // 迅捷 50 层整笔回技 15 点，按固定判定序列，模组加速期内外分段计算回技等待。
  const glove = calculate({ ...input, equips: ['chess_item_2_10_e_b'], flatAttackSpeed: 100 });
  expect(glove.totalDamage.value).toBeCloseTo(146662.91, 1);
  const swift = calculate({ ...input, skillId: 'skchr_angel2_2', bonds: [{ bondId: 'swiftShip', stacks: 50, activeChars: 2 }] });
  expect(swift.killTimeSec).toBeCloseTo(404.7573, 3);
});

it('迅捷 50 层：各概率分支分别推算模组回技（返还后差 15 点全在加速期内 → 12 秒；未返还 25.09 秒）', () => {
  const swift = { ...input, skillId: 'skchr_angel2_2', bonds: [{ bondId: 'swiftShip', stacks: 50, activeChars: 2 }], durationSec: 180 };
  const p = .2 + 50 * .0035, D = 40 * 11 / 30;
  // 未返还：结束时生命 100% − 1 个攻击间隔的流失，加速 20 − 11/30 秒拿 1.25/秒，其余 1/秒。
  const fail = 30 - (20 - 11 / 30) * .25, succ = 15 / 1.25;
  const walk = (start: number): number => start >= 180 ? 0 : Math.min(start + D, 180) - start
    + p * walk(start + D + succ) + (1 - p) * walk(start + D + fail);
  const skillTime = walk(5.6);
  const atk = elite * 1.18, T = 11 / 30;
  const skill = beast(atk * 2.7) / T + beast(atk * 1.85) * .35 / T, normal = beast(atk) / 1.3;
  same(calculate(swift).totalDamage.value, skillTime * skill + (180 - skillTime) * normal);
});

it('循环回技时间：二技能 25.09 秒、三技能 30.325 秒（时间轴末尾切到稳定循环）', () => {
  expect(calculate({ ...input, skillId: 'skchr_angel2_2' }).cycle!.spRecoverSec).toBeCloseTo(30 - (20 - 11 / 30) * .25, 6);
  expect(calculate(input).cycle!.spRecoverSec).toBeCloseTo(30.325, 6);
});

it('普通阶三技能超长战斗：每 13+35 秒一轮，坐标每隔一轮炮击，击杀用时逐轮手算', () => {
  const atk = 587 * 1.33, normal = beast(587 * 1.18) / 1.3;
  const skill = beast(atk * 1.15) * 5 / 1.3 + beast(atk * 1.5) * 5 * .25 / 1.3, cannon = beast(atk * 2.5);
  let time = 13, dealt = 13 * normal, kill = NaN;
  for (let n = 0; Number.isNaN(kill); n++) {
    if (n % 2 === 0) dealt += cannon;
    if (dealt + 13 * skill >= 596700) { kill = time + (596700 - dealt) / skill; break; }
    dealt += 13 * skill; time += 13;
    if (dealt + 35 * normal >= 596700) { kill = time + (596700 - dealt) / normal; break; }
    dealt += 35 * normal; time += 35;
  }
  expect(calculate({ ...input, tier: 'a' }).killTimeSec).toBeCloseTo(kill, 4);
});
