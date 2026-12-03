import { operatorAttack } from './operator-attack.ts';

export const swireOverride = operatorAttack('physical', ({ b, trait, blocked, hit, notes }) => {
  // 近距离作战指导的目标为周围八格的其他近战单位。独自对敌也不触发模组的邻近干员回技。
  notes.push('以诗怀雅单人输出计，周围八格没有其他近战干员。');
  const scale = blocked ? 1 : trait.atk_scale;
  return { normal: hit(false, { scale }), skill: hit(true, { scale, atk: b.atk }) };
});
