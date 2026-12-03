import { expect, it } from 'vitest';
import { calculate } from '../../calc.ts';
import type { BossData, CalcInput, OperatorData, SkillData } from '../../types.ts';
import operators from '../../../data/generated/operators.json' with { type: 'json' };
import skills from '../../../data/generated/skills.json' with { type: 'json' };
import bosses from '../../../data/generated/bosses.json' with { type: 'json' };
import { battleEffects } from '../../effects/common.ts';
import { generic } from '../generic.ts';
import { caledoOverride } from './char_4169_caledo.ts';

function run(charId: string, skillId: string, options: Partial<CalcInput> = {}) {
  return calculate({ tier: 'b', bossId: 'boss_1', modeId: 'mode_single_10', bonds: [], equips: [], charId, skillId, ...options });
}
const physical = (atk: number, def: number) => Math.max(atk - def, atk * 0.05);

it('诗怀雅给周围友军的加攻不计入自身，两技能独立结算', () => {
  const atk = 679 + 33 / 79;
  const first = run('char_308_swire', 'skchr_swire_1');
  const second = run('char_308_swire', 'skchr_swire_2', { flatAtk: 371 });
  expect(first.model).toBe('override');
  expect(first.skill!.stats.atk).toBeCloseTo(atk, 8);
  expect(second.skill!.components[0]!.perHit).toBeCloseTo(physical(atk * 1.5 + 371, 1000), 8);
});

it('截云首部署天赋和模组穿防作用于飞轮，飞轮每秒一跳', () => {
  const atk = (813 + 61 / 79) * 1.13 + 524;
  const res = run('char_4078_bdhkgt', 'skchr_bdhkgt_2', { flatAtk: 524, flatAttackSpeed: 73 });
  expect(res.normal.components[0]!.perHit).toBeCloseTo(physical(atk, 900), 8);
  const wheel = res.skill!.components.find(c => c.label === '飞轮')!;
  expect(wheel.perHit).toBeCloseTo(physical(atk * 1.2, 900), 8);
  expect(wheel.hitsPerSec).toBe(1);
  expect(res.skill!.components[0]!.hitsPerSec).toBe(0);
});

it('镜匠狂躁达到领袖阈值后，按实际时刻逐跳扣血', () => {
  // 镜匠精锐二技能在 20 秒开启。第 7 次技能攻击在 30.4 秒命中，累计超过 2000。
  // 首跳与次跳之间虽有一次普攻，两次取差各自跨过的只有一个元素跳点。
  const total = (durationSec: number) => run('char_4169_caledo', 'skchr_caledo_2', { durationSec }).totalDamage.value;
  expect(total(31.41) - total(31.39)).toBeCloseTo(290, 6);
  expect(total(32.41) - total(32.39)).toBeCloseTo(420, 6);
  // 一技能受击回复 6 次，每隔 4 秒受击。第 24 秒的普通攻击正好被强化攻击替换。
  const before = run('char_4169_caledo', 'skchr_caledo_1', { durationSec: 23.99 });
  const after = run('char_4169_caledo', 'skchr_caledo_1', { durationSec: 24.01 });
  expect(after.totalDamage.value - before.totalDamage.value).toBeCloseTo(physical((574 + 64 / 79) * 2.5, 1000), 6);
});

it('镜匠受到法伤时自身也可爆发狂躁，保留当前普攻进度并提高攻速', () => {
  const operator = (operators as unknown as OperatorData[]).find(op => op.charId === 'char_4169_caledo')!;
  const tier = operator.tiers.b;
  const skill = skills.skchr_caledo_2 as SkillData;
  const level = skill.levels[tier.skillLevel]!;
  const target = (bosses as BossData[])[0]!;
  const boss: BossData = { ...target, normalAttackType: 'arts',
    attributes: { ...target.attributes!, atk: 1000, epResistance: 100 },
    attributeSource: ['手算目标.attributes={"baseAttackTime":1,"attackSpeed":100}'] };
  const model = caledoOverride({ operator, tier, skill, level, boss }, generic(operator, tier, skill, level, boss, battleEffects()));
  // 20 秒开技。1000 × 0.9 × 0.15 × 1.15 = 155.25，技能内第七次受击（27 秒）爆条。
  // 25.6 秒的普攻后已过 7/8 间隔，提速后的剩余 1/8 × 32/30 秒在 27.133… 秒结算。
  const total = (t: number) => model.customTimeline!(t, Infinity).totalDamage;
  expect(total(27.15) - total(27.12)).toBeCloseTo(physical((574 + 64 / 79) * 1.9, 1000), 6);
});
