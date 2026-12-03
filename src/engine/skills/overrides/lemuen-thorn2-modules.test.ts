import { expect, it } from 'vitest';
import { calculate } from '../../calc.ts';
import type { CalcInput } from '../../types.ts';

const input = { tier: 'b', bossId: 'boss_1', modeId: 'mode_single_10', equips: [], bonds: [] } satisfies Partial<CalcInput>;
const thorns = (slot: number) => calculate({ ...input, charId: 'char_1039_thorn2',
  uniEquipId: 'uniequip_003_thorn2', skillId: `skchr_thorn2_${slot}`, durationSec: 30 });
const lemuen = (slot: number, durationSec: number, potential = 0) => calculate({ ...input, charId: 'char_4193_lemuen',
  uniEquipId: 'uniequip_003_lemuen', skillId: `skchr_lemuen_${slot}`, durationSec, potential });

it('边界感只放大炼金单元的攻击力快照，治疗单元和部署单元不会打伤敌人', () => {
  const atk = 533.6404494382023 * 1.1;
  const normalDps = atk * .05 / (41 / 30);
  const s1 = thorns(1);
  expect(s1.normal.stats.atk).toBeCloseTo(atk, 8);
  expect(s1.normal.stats.attackSpeed).toBe(110);
  expect(s1.totalDamage.value).toBeCloseTo(30 * normalDps, 8);
  const s2 = thorns(2);
  // 11 秒首投，存在 15 + 3 秒。普攻仍按本体攻击力，单元用投掷时的 115%。
  const tick = atk * 1.15 * 1.4 * .75;
  expect(s2.skill!.components.find(c => c.label === '炼金单元')!.perHit).toBeCloseTo(tick, 8);
  expect(s2.totalDamage.value).toBeCloseTo(30 * normalDps + 18 * tick, 8);
  expect(s2.cycle!.spRecoverSec).toBe(24);
});

it('边界感三技能按一个区域、逐秒的减防抗和缓存攻击力手算', () => {
  const atk = 533.6404494382023 * 1.1;
  const interval = 41 / 30;
  let total = 24 * atk * .05 / interval;
  // 24 秒投掷，30 秒窗口计入六个阶段。降防、降抗和普通攻击均不乘 115%。
  for (let age = 0; age < 6; age++) {
    const reduction = .33 + .008 * age;
    total += Math.max(atk * .05, atk - 1000 * (1 - reduction)) / interval;
    total += atk * 1.15 * (1.5 + .12 * age) * (1 - .25 * (1 - reduction));
  }
  expect(thorns(3).totalDamage.value).toBeCloseTo(total, 8);
});

it.each([[0, 6, 1.32, 1247.8539325842696], [5, 4, 1.35, 1293.8539325842696]])(
  '胜算在潜能 %i 的通缉前后分别结算距离和自身增伤', (potential, marked, scale, atk) => {
    const dps = (atk - 1000) * 1.15 / 2.7;
    expect(lemuen(1, marked, potential).totalDamage.value).toBeCloseTo(dps * marked, 8);
    expect(lemuen(1, marked + 1, potential).totalDamage.value).toBeCloseTo(dps * (marked + scale), 8);
  });

it('胜算二技能和三技能各自按弹药与攻击力快照手算', () => {
  const atk = 1247.8539325842696;
  const factor = 1.15 * 1.32;
  const opening = (atk - 1000) * 1.15 / 2.7;
  const marked = opening * 1.32;
  const mature = (1.1 * atk - 1000) * factor / 2.7;
  // 二技能 22 秒首开，已过 20 秒加攻与扩容阈值。每发最多瞄准 3 秒，加 1.2 秒后摇。
  const s2 = lemuen(2, 30);
  const aimed = (atk * 1.6 * 3.9 - 1000) * factor / 4.2;
  expect(s2.totalDamage.value).toBeCloseTo(6 * opening + 14 * marked + 2 * mature + 8 * aimed, 8);
  expect(s2.skill!.components[0]!.derivation.some(s => s.source === 'module:uniequip_003_lemuen' && s.label.includes('最远'))).toBe(true);
  // 三技能 13 秒首开，五弹锁定 2.5 秒，轰炸在 20 秒前全部落地，余下时间照常普攻。
  const s3 = lemuen(3, 30);
  const shot = (atk * 3.9 - 1000) * factor;
  expect(s3.totalDamage.value).toBeCloseTo(6 * opening + (20 - 6 - 2.5) * marked + 10 * mature + 5 * shot, 8);
});
