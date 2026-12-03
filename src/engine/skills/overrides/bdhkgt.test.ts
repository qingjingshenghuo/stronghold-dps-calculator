import { expect, it } from 'vitest';
import { calculate } from '../../calc.ts';

it.each([0, 100])('截云二技能在额外 %i 攻速下仍于每个整秒命中一次，末跳后恢复普攻回技', flatAttackSpeed => {
  const total = (durationSec: number) => calculate({
    charId: 'char_4078_bdhkgt', skillId: 'skchr_bdhkgt_2', tier: 'b', bossId: 'boss_1',
    modeId: 'mode_single_10', equips: [], bonds: [], flatAtk: 524, flatAttackSpeed, durationSec,
  }).totalDamage.value;
  // 精锐七级攻击回复12次后开技。穿透100点防御，飞轮每秒一次、共15次。
  const interval = 2.8 * 100 / (100 + flatAttackSpeed);
  const first = 12 * interval;
  const atk = (813 + 61 / 79) * 1.13 + 524;
  const normal = atk - 900, wheel = 1.2 * atk - 900;
  expect(total(first - .001)).toBeCloseTo(11 * normal, 6);
  const opening = total(first);
  expect(opening).toBeCloseTo(12 * normal, 6);
  for (const [offset, ticks] of [[.25, 0], [.999, 0], [1, 1], [1.25, 1], [14.999, 14], [15, 15]]) {
    expect(total(first + offset) - opening).toBeCloseTo(ticks * wheel, 6);
  }
  const end = first + 15;
  expect(total(end + interval - .001)).toBeCloseTo(opening + 15 * wheel, 6);
  expect(total(end + interval)).toBeCloseTo(opening + 15 * wheel + normal, 6);
  const second = end + 12 * interval;
  expect(total(second + .999)).toBeCloseTo(24 * normal + 15 * wheel, 6);
  expect(total(second + 1)).toBeCloseTo(24 * normal + 16 * wheel, 6);
});
