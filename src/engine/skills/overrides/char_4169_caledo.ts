import { damage } from '../../damage.ts';
import { bossAttackInterval } from '../../effects/boss-attack.ts';
import { elementCooldown } from '../../effects/elemental.ts';
import { actionModel, duelAttack } from './duel-attack.ts';
import { duelClock } from './duel-clock.ts';
import { actionDamage, isBlocked } from './shared.ts';

// 敌方狂躁参数来自 https://prts.wiki/w/元素 。积累按干员攻击力计算，爆发才扣除敌方生命。
export const caledoOverride = actionModel([
  '按单个地面目标持续交战。狂躁满条后每秒结算一次元素伤害，首跳 290，后续每跳增加 130；期间敌方攻速增加 20 点。',
  '阻挡模组沿用计算器当前的阻挡状态。受击按 Boss 基础普攻每次命中一段计算，特殊连击、技能和转火未计入。',
], (ctx, model) => {
  const e = model.battle!, b = ctx.level.blackboard.nums;
  const nextAttackSkill = ctx.level.spType === 'ON_DEFEND';
  const blocked = isBlocked(ctx.boss);
  const normal = duelAttack(ctx, e, false, 'physical');
  const skill = duelAttack(ctx, e, true, 'physical', b.atk, 0, { scale: b.atk_scale });
  const frenzyNormal = duelAttack(ctx, e, false, 'physical', 0, 50);
  const frenzySkill = duelAttack(ctx, e, true, 'physical', b.atk, 50, { scale: b.atk_scale });
  const gaugeRatio = nextAttackSkill ? b.ep_damage_ratio! : b['attack@ep_damage_ratio']!;
  const moduleScale = blocked ? ctx.tier.trait?.blackboard.nums.ep_damage_scale ?? 1 : 1;
  const gain = skill.stats.atk * gaugeRatio * moduleScale * Math.max(0, 1 - (ctx.boss.attributes?.epResistance ?? 0) / 100);
  const threshold = ctx.boss.levelType === 'NORMAL' || ctx.boss.levelType === 'ELITE' ? 1000 : 2000;
  const enemy = bossAttackInterval(ctx.boss);
  const fastInterval = enemy.baseAttackTime * 100 / (enemy.attackSpeed + 20);
  const incomingType = ctx.boss.normalAttackType;
  const incomingAtk = ctx.boss.attributes?.atk;
  // “多面镜”按减免前的实际物法伤害转化，来源见 https://prts.wiki/w/镜匠 的技能与模组备注。
  const incomingDamage = incomingType && incomingAtk !== undefined ? damage({
    type: incomingType, attack: incomingAtk, defense: ctx.tier.attributes.def, resistance: ctx.tier.attributes.magicResistance,
  }).perHit : 0;
  const selfGain = incomingDamage * (b.ep_damage_ratio ?? 0) * moduleScale;
  if (!nextAttackSkill || !incomingType) {
    const note = selfGain > 0
      ? `假设镜匠持续承受 Boss 普攻并存活。技能中每次受击积累 ${+selfGain.toFixed(2)} 点自身狂躁，达到 1000 点后自身攻速 +50，持续 15 秒；未计额外技能伤害。`
      : '目标没有已确认的普通攻击，本场不主动赋予受击技力或自身狂躁。';
    model.notes.push('近似：' + note);
    model.assumptions!.push(note);
  }
  const burstDuration = elementCooldown(15, e);
  const elemental = damage({ type: 'elemental', attack: 1, target: ctx.boss, epDamageResistance: ctx.boss.attributes?.epDamageResistance }).perHit;
  const eps = 1e-8;
  let gauge = 0, unlock = Infinity, tick = Infinity, tickCount = 0;
  let selfGauge = 0, selfFrenzyEnd = Infinity;
  let incoming = incomingType && (nextAttackSkill || selfGain > 0) ? enemy.interval : Infinity;
  model.elemental = { perSec: gain / skill.stats.attackInterval, note: '仅强化攻击积累狂躁，爆发期间停止积累。' };
  model.lifecycle = nextAttackSkill ? 'instant' : 'timed';
  return duelClock(ctx, model, {
    normal, skill, nextAttack: nextAttackSkill,
    length: () => nextAttackSkill ? 0 : ctx.level.duration,
    panel: state => selfFrenzyEnd < Infinity ? (state.active ? frenzySkill : frenzyNormal) : (state.active ? skill : normal),
    shot: (state, panel) => {
      if (state.active && unlock === Infinity) {
        gauge += gain;
        if (gauge + eps >= threshold) {
          gauge = 0;
          unlock = state.time + burstDuration;
          tick = state.time + 1;
          tickCount = 0;
          incoming = state.time + (incoming - state.time) * fastInterval / enemy.interval;
        }
      }
      return actionDamage(panel);
    },
    nextEvent: () => Math.min(incoming, tick, unlock, selfFrenzyEnd),
    event: state => {
      let loss = 0;
      if (tick <= state.time + eps) {
        tickCount++;
        loss = (160 + 130 * tickCount) * elemental;
        tick++;
      }
      if (selfFrenzyEnd <= state.time + eps) selfFrenzyEnd = Infinity;
      if (incoming <= state.time + eps) {
        if (nextAttackSkill && !state.active) state.sp += ctx.level.increment;
        if (state.active && selfFrenzyEnd === Infinity) {
          selfGauge += selfGain;
          if (selfGauge + eps >= 1000) {
            selfGauge = 0;
            selfFrenzyEnd = state.time + 15;
          }
        }
        incoming += unlock === Infinity ? enemy.interval : fastInterval;
      }
      if (unlock <= state.time + eps) {
        incoming = state.time + (incoming - state.time) * enemy.interval / fastInterval;
        tick = unlock = Infinity;
      }
      return loss;
    },
  });
});
