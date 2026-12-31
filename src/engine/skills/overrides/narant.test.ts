import { expect, it } from 'vitest';
import { calculate } from '../../calc.ts';
import type { CalcInput } from '../../types.ts';

const input: CalcInput = { charId: 'char_4138_narant', tier: 'b', skillId: 'skchr_narant_3',
  bossId: 'boss_17', modeId: 'mode_single_10', equips: [], bonds: [], durationSec: 180 };
const run = (slot: number, options: Partial<CalcInput> = {}) =>
  calculate({ ...input, skillId: 'skchr_narant_' + slot, ...options });
const six = { bondId: 'sargonShip', activeChars: 6, stacks: 10 };
const strategy = { ...six, bandId: 'band_sargon' };
const y = 'uniequip_003_narant';
// 矩兽防御 1000，明力 ×0.8。精二 60 的基础攻击按等级插值，不含模组。
const hit = (atk: number, def: number) => Math.max(atk - def, .05 * atk) * .8;
const base = 546 + (675 - 546) * 59 / 89;

it('旋刃第 9 秒切换并保持，单目标不弹射，前十击逐次偷取', () => {
  const r = run(1, { tier: 'a', durationSec: 20 });
  // 每秒 1 次。前 9 秒普攻，第 10 次攻击使用 140% 倍率，之后偷满 250 攻与 200 防。
  let total = 0;
  for (let i = 0; i < 20; i++) {
    const n = Math.min(i, 10);
    total += hit((546 + 25 * n) * (i < 9 ? 1 : 1.4), 1000 - 20 * n);
  }
  expect(r.lifecycle).toBe('permanent');
  expect(r.totalDamage.value).toBeCloseTo(total, 7);
});

it('六人娜仁图亚：吞日三枚投射物及一次回收，偷取在百分比加攻之后结算', () => {
  const r = run(3, { bonds: [strategy], durationSec: 39 });
  // X3 攻击 +45。25×12%=300% 加攻，攻速 400 对应 8 帧，投射物往返 1/15+1/3.75=10 帧。
  // 19 秒蓄技，57 次普攻。每次近身偷取两份，6 次后叠满。第 19 至 39 秒攻击 60 次。
  const panel = (base + 45) * 4;
  let opening = 0;
  for (let i = 0; i < 57; i++) {
    const n = Math.min(6, i);
    opening += hit((panel + 50 * n) * 1.1, 1000 - 40 * n);
  }
  const atk = (panel + 300) * 1.1;
  const action = 3 * hit(atk * 1.6, 760) + hit(atk * 1.4, 760);
  expect(r.skill!.stats.atk).toBeCloseTo(panel + 300, 8);
  expect(r.skill!.stats.attackSpeed).toBe(400);
  expect(r.skill!.stats.attackInterval).toBeCloseTo(10 / 30, 9);
  expect(r.normal.dps).toBeCloseTo(opening / 19, 7);
  expect(r.skill!.dps).toBeCloseTo(action * 3, 7);
  expect(r.totalDamage.value).toBeCloseTo(opening + 60 * action, 6);
  expect(r.accuracy).toBe('approx');
});

it('恶魇：去程和折返各过防御，突进限制高攻速，普攻回技仍按普攻间隔', () => {
  const r = run(2, { bonds: [{ ...six, activeChars: 3 }] });
  const atk = (base + 45 + 300) * 1.1;
  // 1/15 + 0.5 + 1.5/3.75 = 29/30 秒；再次蓄满要 18 次普攻。
  expect(r.skill!.stats.attackInterval).toBeCloseTo(29 / 30, 9);
  expect(r.skill!.dps).toBeCloseTo((hit(atk * 2.25, 760) + hit(atk * 1.7, 760)) * 30 / 29, 7);
  expect(r.cycle!.spRecoverSec).toBeCloseTo(6, 8);
});

it('五阶 X1 保留近身倍率，潜能改变攻击与偷取上限', () => {
  const r = run(3, { diyShopLevel: 5, potential: 5 });
  const atk = base + 25 + 27 + 270;
  expect(r.skill!.stats.atk).toBeCloseTo(atk, 8);
  expect(r.skill!.components[0]!.perHit).toBeCloseTo(hit(atk * 1.1 * 1.6, 790), 8);
});

it('Y3 在第 6 秒加攻，每 5 次普攻回 1 技力，区分攻击回复与自然回复', () => {
  const panel = base + 40;
  const r = run(2, { uniEquipId: y, durationSec: 9 });
  // 恶魇初始 8/18，普攻 9 次 + 回收 1 点，9 秒开技。再开需要 15 次攻击 + 3 点。
  let opening = 0;
  for (let i = 0; i < 9; i++) opening += hit(panel * (i < 6 ? 1 : 1.15) + i * 25, 1000 - i * 20);
  expect(r.totalDamage.value).toBeCloseTo(opening, 7);
  expect(r.skill!.stats.atk).toBeCloseTo(panel * 1.15 + 225, 8);
  expect(r.cycle!.spRecoverSec).toBeCloseTo(15, 8);
  // 吞日初始 17/36，16 秒 + 3 点就绪，此后 30 秒 + 6 点。
  const s = run(3, { uniEquipId: y, durationSec: 36 });
  expect(s.totalDamage.value).toBeCloseTo(16 * s.normal.dps + 20 * s.skill!.dps, 6);
  expect(s.cycle!.spRecoverSec).toBeCloseTo(30, 8);
});

it('萨尔贡策略对其他成员也生效，普通六人保留流沙，三人和非成员忽略策略', () => {
  const member = { charId: 'char_127_estell', skillId: 'skcom_atk_up[2]' };
  const three = { ...six, activeChars: 3 };
  const standard = run(1, { ...member, bonds: [six] });
  const special = run(1, { ...member, bonds: [strategy] });
  expect(standard.skill!.components.filter(c => c.source.startsWith('bond:sargonShip:'))).toHaveLength(2);
  expect(special.skill!.components.some(c => c.source.startsWith('bond:sargonShip:'))).toBe(false);
  expect(special.normal.stats.atk).toBeCloseTo(4 * standard.normal.stats.atk, 8);
  expect(special.skill!.stats.atk).toBeCloseTo(standard.skill!.stats.atk + 3 * standard.normal.stats.atk, 8);
  expect(run(3, { bonds: [{ ...three, bandId: 'band_sargon' }] }).totalDamage).toEqual(run(3, { bonds: [three] }).totalDamage);
  const skadi = { charId: 'char_263_skadi', skillId: 'skchr_skadi_2' };
  expect(run(2, { ...skadi, bonds: [strategy] }).totalDamage).toEqual(run(2, skadi).totalDamage);
});
