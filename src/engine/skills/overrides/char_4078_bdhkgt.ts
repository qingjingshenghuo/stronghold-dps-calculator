import { skillPulse } from './attack-sequence.ts';
import { operatorAttack } from './operator-attack.ts';

export const bdhkgtOverride = operatorAttack('physical', ({ n, b, talent, trait, hit, add, notes }) => {
  const atk = talent(0).atk ?? 0;
  const defPen = trait.def_penetrate_fixed;
  const normal = hit(false, { atk, defPen });
  if (n === 1) return { normal, skill: hit(true, { atk: atk + b.atk!, speed: b.attack_speed, defPen }) };

  notes.push('按首次部署，目标处于飞轮落点。技能期间飞轮按黑板间隔命中，本体停止普攻，忽略飞行时间。');
  const idle = hit(true, { type: 'none', atk });
  const skill = add(idle, true, '飞轮', { atk, defPen, scale: b.atk_scale, fixedInterval: b.interval });
  const perTick = skill.components.at(-1)!.perHit;
  return { normal, skill, sequence: {
    discreteAttacks: true,
    immediateAttackRecovery: true,
    pulse: state => ({ ...skillPulse(state, b.interval!, b.projectile_delay_time!, perTick), hits: 1 }),
  } };
});
