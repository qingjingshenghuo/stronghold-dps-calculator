import { battleEffects, type BattleEffects } from '../../effects/common.ts';
import { frameInterval } from '../../stats.ts';
import { defineRotation } from './rotation.ts';
import { phase } from './shared.ts';

// PRTS https://prts.wiki/w/娜仁图亚 特性、恶魇备注：去程 15 格/秒，回程 3.75 格/秒，
// 二技能命中后以 1 格/秒继续向前。假设单 Boss 静止在正前方一格，忽略前摇与投射物起点偏移。
function flightTime(ahead: number) {
  const distance = 1, forwardSpeed = 1;
  return frameInterval(distance / 15 + ahead + (distance + ahead * forwardSpeed) / 3.75);
}

export const narantOverride = defineRotation((ctx, base) => {
  const e = base.battle ?? battleEffects();
  const { tier, level, elapsed, damageEvents } = ctx;
  const slot = ctx.operator.skillIds.indexOf(ctx.skill.skillId) + 1;
  const b = level.blackboard.nums;
  const projectiles = b.cnt ?? 1;
  const secondary = b['attack@atk_scale_comeback'] ?? b.atk_scale_aoe;
  const talent = tier.talents.find(t => t.index === 0)!;
  const steal = talent.blackboard.nums;
  // X 模组近身触发次数仅在升级天赋描述中给出。PRTS「偷取」：自身与目标均为最终加算。
  const times = Number(talent.desc.match(/偷取触发(\d+)次/)?.[1] ?? 1);
  const step = steal['attack@steal_atk']! * times;
  const max = steal['attack@steal_atk_max']! / step;
  const source = `talent:${ctx.operator.charId}:1`;
  const stolen = e.stats.find(s => s.source === source)?.value ?? 0;
  const defense = Math.min(steal['attack@steal_def_max']!, stolen / step * times * steal['attack@steal_def']!);
  const closeScale = tier.talents.find(t => t.prefabKey === '10')?.blackboard.nums.atk_scale ?? 1;
  const untouched = tier.talents.find(t => t.prefabKey === '2_1_root')?.blackboard.nums;
  const trait = tier.trait?.blackboard.nums;
  const battle: BattleEffects = {
    ...e, defReductionFixed: e.defReductionFixed + defense,
    stacks: [...e.stacks, {
      trigger: 'attack', max, perSkillAttack: projectiles + (secondary ? 1 : 0),
      modifier: { stat: 'atk', bucket: 'finalAdd', value: step, source, label: '我见，我得 · 偷取攻击力' },
    }],
  };
  if (untouched && elapsed >= untouched.interval!) {
    battle.stats = [...e.stats, { stat: 'atk', bucket: 'pct', value: untouched.atk!, source: tier.uniEquipId!, label: '婀娜虚影 · 未受伤加攻' }];
  }

  const normalTime = flightTime(0);
  const skillTime = flightTime(b['attack@move_ahead_time'] ?? 0);
  const common = { type: 'physical' as const, elapsed, damageEvents };
  const normal = phase(ctx, battle, { ...common, ownerActions: 1, scale: closeScale, returnInterval: normalTime });
  const active = { ...common, active: true, returnInterval: skillTime };
  const skill = phase(ctx, battle, { ...active, ownerActions: 1, hits: projectiles, scale: closeScale * b['attack@atk_scale']! });
  if (secondary) {
    // 折返或回收另过一次防御，能触发逐段附伤，但不再触发一次攻击动作。
    const extra = phase(ctx, { ...battle, splash: undefined }, { ...active, scale: closeScale * secondary });
    extra.components[0]!.label = slot === 2 ? '折返伤害' : '回收范围伤害';
    skill.components.push(...extra.components);
    skill.dps += extra.dps;
  }
  const assumptions = [
    `Boss 静止于正前方 1 格。按 PRTS 投射物速度估算，普攻回收需 ${normalTime.toFixed(2)} 秒，技能回收需 ${skillTime.toFixed(2)} 秒，忽略前摇与发射位置偏移。`,
    `每段本体命中触发 ${times} 次偷取，同次攻击的各段结算后统一叠加，最多获得 ${steal['attack@steal_atk_max']} 攻击力、降低目标 ${steal['attack@steal_def_max']} 防御力。`,
  ];
  if (closeScale !== 1) assumptions.push(`X 模组按周围 8 格内命中，各段攻击倍率 ×${closeScale}。`);
  if (slot === 1) assumptions.push('旋刃首次就绪即切换并保持，单 Boss 无其他弹射目标。');
  if (slot === 2) assumptions.push('恶魇的去程与折返各命中一次。');
  if (slot === 3) assumptions.push(`吞日的 ${projectiles} 枚投射物全部命中，回收后范围伤害命中一次。`);
  if (untouched) assumptions.push(`Y 模组假设未受伤，部署 ${untouched.interval} 秒后攻击力 +${untouched.atk! * 100}%。`);
  // 技能期间处于技力锁定，跨技能保留回收计数的机制未核实，按每轮蓄技独立计数。
  const attackSpBonus = trait?.come_back_cnt ? { every: trait.come_back_cnt, gain: trait.sp!, progress: 0 } : undefined;
  if (attackSpBonus) assumptions.push(`Y 模组每回收 ${attackSpBonus.every} 次获得 ${attackSpBonus.gain} 点技力，仅计普攻，每轮蓄技重新计数。`);
  return { normal, skill, battle, assumptions, attackSpBonus, breakpoints: untouched ? [untouched.interval!] : [],
    lifecycle: slot === 1 ? 'permanent' : 'timed', duration: slot === 1 ? Infinity : level.duration };
});
