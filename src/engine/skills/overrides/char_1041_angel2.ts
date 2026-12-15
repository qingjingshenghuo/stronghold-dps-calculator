import tokensJson from '../../../data/generated/tokens.json' with { type: 'json' };
import { battleEffects, type BattleEffects } from '../../effects/common.ts';
import { resolveTokenTier } from '../../operator-state.ts';
import type { StatModifier } from '../../stats.ts';
import { swiftRefundSucceeds } from '../../swift.ts';
import type { PhaseResult, TokenData } from '../../types.ts';
import { defineRotation } from './rotation.ts';
import { phase, type PhaseOptions } from './shared.ts';
import { stats } from '../../stats.ts';

// 新约能天使（自选干员）。机制来源：
// - 游戏数据 Kengxxiao/ArknightsGameData@9a71210：skill_table、character_table、battle_equip_table，
//   battle/buff_template_data.json 的 angel2_*：
//   · angel2_t_1[self]/[target]：每消耗 1 发弹药回复自身 hp_ratio 生命，并做一次 prob 判定；成功次数即本轮轰炸次数，
//     对消耗者攻击范围内的敌人造成 aoe_atk_scale × 攻击力的物理伤害（angel2_t_1[target][dmg]，普通伤害、无持续标记）。
//   · angel2_t_2：携带弹药类技能（durationType AMMO）的干员攻击力 +atk（MULTIPLIER，百分比区），拉特兰干员 ×mult。
//   · angel2_tr[e]（模组特性）：生命值高于 hp_ratio 时技力自然回复 +sp_recovery_per_sec。
//   · angel2_s_2[select_target]：成功偷取攻速时弹药 +recover_each_cnt。
//   · angel2_s_3[card_eff]：三技能结束时收回召唤物（投递坐标）。
// - PRTS https://prts.wiki/w/新约能天使 天赋与技能备注：天赋1「根据本轮消耗数量循环处理…治疗与轰炸概率」（三技能每次攻击消耗 5 发 → 5 次判定）；
//   二技能「攻击间隔降低(-0.7)」（基础间隔按秒加算）、「技能期间的普通攻击始终采用缓存攻击力」；
//   三技能「在非攻击动画期间，存在投递坐标…立即进行一次对投递坐标的特殊的普通攻击，此攻击不消耗弹药，溅射半径1.8」。
// - 召唤物「原格再部署、间隔 respawnTime」沿用望的口径（char_2027_wang.ts，PRTS 卫戍协议/帮助）。
// 模型假设（游戏数据查不到）：天赋1包括她自己消耗的弹药；天赋2对她自己生效，且隐藏势力拉特兰计入翻倍；
// 二技能攻击范围内有可偷取攻速的友方干员；投递坐标预设在 Boss 身旁 1.8 格内。
const TARGET = 'token_10056_angel2_target';
/** 代表时间轴至少推进到 180 秒窗口之后，并推进到粗估伤害达到 Boss 生命 1.3 倍（击杀用时），最多 10000 秒。 */
const MIN_HORIZON = 180, MAX_HORIZON = 10_000;

interface Plan {
  end: number; edges: number[]; bonusAt: (t: number) => boolean; steadyBonus: number; cannonAt: (t: number) => number;
  /** 推算时读到的迅捷回技判定（第 k 次、概率、结束时刻、结果）：换到别的概率分支时据此判断能否复用。 */
  decisions: [number, number, number, boolean][];
}
interface PlanInput {
  cost: number; init: number; rate: number; bonus: number; threshold: number; drain: number; heal: number;
  ammo: number; ammoPerAttack: number; refundSp: number; refundProb: number; respawn: number;
  /** 当前面板的攻击间隔：技能/非技能、时刻（限时属性）与叠层计数。 */
  interval: (active: boolean, t: number, counts: number[]) => number;
  stacks: { trigger: 'skill' | 'attack' | 'second'; max: number }[];
  expiries: number[];
  /** 粗估伤害：非技能期、技能期每秒，开技炮击一次；用于决定推进到多久。 */
  normalDps: number; skillDps: number; cannon: number; hp: number;
}

/**
 * 按「生命值高于 80% 才加技力」推进一条代表时间轴：特性每秒流失生命，技能期间每消耗 1 发弹药回复生命。
 * 叠层（每秒/每次攻击/每次开技）与限时属性带来的攻速变化按时间轴同样的规则推算，因此同一次计算里结果固定，
 * 不随重建时刻改变。迅捷回技通过 swiftRefundSucceeds 读取当前概率分支，与时间轴的分支一致。
 * 给出生命跨过阈值的时刻（时间轴在这些时刻重建技力回复速度），以及投递坐标在各次开技时是否在场。
 */
function planCycles(input: PlanInput): Plan {
  const { cost, rate, bonus, threshold, drain, heal, ammo, ammoPerAttack, refundSp, refundProb, respawn, stacks } = input;
  const attacks = Math.ceil(ammo / ammoPerAttack - 1e-9);
  const starts: number[] = [], ends: number[] = [], edges: number[] = [], cannons: boolean[] = [];
  const counts = stacks.map(() => 0);
  let t = 0, sp = Math.min(cost, input.init), hp = 1, active = -1, progress = 0, heals = 0, k = 0, above = hp > threshold;
  let swing = 0, lastWithdraw = -Infinity, dealt = 0;
  const decisions: Plan['decisions'] = [];
  const flip = () => { if ((hp > threshold) !== above) { above = hp > threshold; edges.push(t); } };
  const pending = (trigger: string) => stacks.some((s, i) => s.trigger === trigger && counts[i]! < s.max);
  const bump = (trigger: string, n = 1) => stacks.forEach((s, i) => { if (s.trigger === trigger) counts[i] = Math.min(s.max, counts[i]! + n); });
  for (let guard = 0; guard < 200_000; guard++) {
    if (t >= MAX_HORIZON || t >= MIN_HORIZON && dealt >= 1.3 * input.hp) break;
    if (active < 0 && sp >= cost - 1e-9) {
      sp -= cost; active = t; progress = 0; heals = 0; starts.push(t);
      const present = starts.length === 1 || t >= lastWithdraw + respawn - 1e-9;
      cannons.push(present);
      if (present) dealt += input.cannon;
      bump('skill');
    }
    if (active >= 0 && heals === 0) { hp = Math.min(1, hp + heal * ammoPerAttack); heals = 1; flip(); }
    // 当前面板在下一个事件前不变：按事件精确推进。
    const T = input.interval(active >= 0, t, counts);
    const events = [MAX_HORIZON, ...input.expiries.filter(x => x > t + 1e-9)];
    if (hp > threshold && drain > 0) events.push(t + (hp - threshold) / drain);
    if (pending('second')) events.push(Math.floor(t + 1e-9) + 1);
    if (pending('attack')) events.push(t + (1 - swing) * T);
    let r = 0;
    if (active >= 0) {
      if (heals < attacks) events.push(t + (heals - progress) * T);
      events.push(t + (attacks - progress) * T);
    } else {
      r = rate + (hp > threshold ? bonus : 0);
      if (r > 0) events.push(t + (cost - sp) / r);
    }
    const at = Math.min(...events), dt = at - t;
    const crossing = hp > threshold && drain > 0 && Math.abs(at - (t + (hp - threshold) / drain)) < 1e-9;
    hp = crossing ? threshold : Math.max(0, hp - drain * dt);
    dealt += (active >= 0 ? input.skillDps : input.normalDps) * dt;
    swing += dt / T;
    if (active >= 0) progress += dt / T; else sp = Math.min(cost, sp + r * dt);
    t = at;
    if (swing >= 1 - 1e-9) { swing = Math.max(0, swing - 1); bump('attack'); }
    if (pending('second')) stacks.forEach((s, i) => { if (s.trigger === 'second') counts[i] = Math.min(s.max, Math.floor(t + 1e-9)); });
    if (active >= 0) {
      while (heals < attacks && progress >= heals - 1e-9) { hp = Math.min(1, hp + heal * ammoPerAttack); heals++; }
      if (progress >= attacks - 1e-9) {
        ends.push(t);
        if (cannons.at(-1)) lastWithdraw = t;
        if (refundSp > 0) {
          const refunded = swiftRefundSucceeds(k, refundProb, t);
          decisions.push([k, refundProb, t, refunded]);
          if (refunded) sp = Math.min(cost, sp + refundSp);
        }
        k++; active = -1;
      }
    }
    flip();
  }
  const end = t;
  const bonusAt = (time: number) => {
    let state = true;
    for (const edge of edges) if (edge <= time + 1e-9) state = !state;
    return state;
  };
  // 推进范围之外（极少用到）：技力按最后一轮的等效回复速度，坐标按「结束后 respawn 秒」的周期比例。
  let steadyBonus = bonus;
  const last = starts.length - 1;
  if (last >= 1 && starts[last]! > ends[last - 1]!) steadyBonus = Math.max(0, Math.min(bonus, cost / (starts[last]! - ends[last - 1]!) - rate));
  const cycle = last >= 1 ? starts[last]! - starts[last - 1]! : Infinity;
  const duration = ends.length ? ends[0]! - starts[0]! : 0;
  const steadyCannon = Number.isFinite(cycle) && cycle > 0 ? 1 / Math.max(1, Math.ceil((duration + respawn) / cycle - 1e-9)) : 1;
  const cannonAt = (time: number) => {
    if (time > end + 1e-9) return steadyCannon;
    // 实际开技与代表时间轴可能差几十毫秒；各轮相隔数十秒，取最近的一轮。
    let index = -1;
    for (let i = 0; i < starts.length; i++) if (index < 0 || Math.abs(starts[i]! - time) < Math.abs(starts[index]! - time)) index = i;
    return index >= 0 && cannons[index]! ? 1 : 0;
  };
  return { end, edges, bonusAt, steadyBonus, cannonAt, decisions };
}

/**
 * 同一次计算里（同一个 effectsAt）代表时间轴只推算一次，不随重建时刻和当时的叠层改变。
 * 迅捷期望会在同一个 effectsAt 下重演不同的概率分支：命中缓存时逐条复核记录的回技判定，有一条不同就重新推算。
 */
const planCache = new WeakMap<object, Map<string, Plan>>();

export const angel2Override = defineRotation((ctx, base) => {
  const e = base.battle ?? battleEffects();
  const slot = ctx.operator.skillIds.indexOf(ctx.skill.skillId) + 1;
  const b = ctx.level.blackboard.nums;
  const source = `skill:${ctx.skill.skillId}`;
  const radio = ctx.tier.talents.find(t => t.index === 0)!.blackboard.nums;
  const pact = ctx.tier.talents.find(t => t.index === 1)?.blackboard.nums;
  const trait = ctx.tier.trait?.blackboard.nums ?? {};
  const assumptions: string[] = [];
  // 天赋2：自己携带弹药类技能（三个技能都是），隐藏势力拉特兰 → 效果翻倍。
  const pactAtk = pact ? pact.atk! * pact.mult! : 0;
  const shared: StatModifier[] = pactAtk ? [{ stat: 'atk', bucket: 'pct', value: pactAtk, source: `talent:${ctx.operator.charId}:2` }] : [];
  const steal = slot === 2 ? b.steal! : 0;
  const mods = (active: boolean): StatModifier[] => [...shared, ...!active ? [] : [
    ...(b.atk ? [{ stat: 'atk' as const, bucket: 'pct' as const, value: b.atk, source }] : []),
    // 偷取（游戏术语：减少目标的基础属性作为自身加成，同类取最高）与鼓舞同类，按最终加算，不受百分比攻速增减影响。
    ...(steal ? [{ stat: 'attackSpeed' as const, bucket: 'finalAdd' as const, value: steal, source }] : []),
  ]];
  const interval = (active: boolean) => ctx.tier.attributes.baseAttackTime + (active && slot === 2 ? b.base_attack_time! : 0);
  const at = { elapsed: ctx.elapsed, damageEvents: ctx.damageEvents };

  // PRTS 特殊机制「缓存攻击力」：依缓存攻击力计算的伤害永远是预计算伤害，无法触发来源的「伤害计算时」事件
  // （弱点伤害转换、动能单手弩的概率加攻等）；「造成伤害时/后」的附加伤害照常。二技能普攻与天赋轰炸都是这种伤害。
  const precomputed = (effects: BattleEffects): BattleEffects => ({ ...effects, weakness: undefined, atkProc: undefined });
  // 本体攻击：一次攻击动作，接入逐击装备与按攻击触发的盟约。
  const body = (active: boolean, opts: PhaseOptions = {}) => phase(ctx, active && slot === 2 ? precomputed(e) : e,
    { type: 'physical', active, ...at, ownerActions: 1, modifiers: mods(active), interval: interval(active), ...opts });
  // 轰炸、坐标炮击：来源是新约能天使，触发「造成伤害时」的附加伤害，但不计为她的攻击动作。
  const separate: BattleEffects = { ...e, judgment: undefined, kazimierz: undefined, splash: undefined, dots: [] };
  const attach = (main: PhaseResult, part: PhaseResult, label: string, tag: string, cast = false): PhaseResult => {
    const parts = part.components.map((c, i) => ({ ...c, label: i ? `${label}·${c.label}` : label,
      source: cast ? `cast:${ctx.operator.charId}:${label}${i ? ':' + c.source : ''}` : i ? c.source : tag,
      ...(cast ? { dps: 0, hitsPerSec: 0 } : {}) }));
    return { ...main, components: [...main.components, ...parts], dps: main.dps + parts.reduce((n, c) => n + c.dps, 0) };
  };
  const side = (main: PhaseResult, active: boolean, label: string, opts: PhaseOptions, cast = false, effects = separate) =>
    attach(main, phase(ctx, effects, { type: 'physical', active, ...at, modifiers: mods(active), ownerActions: 0,
      interval: interval(active), ...opts }), label, `talent:${ctx.operator.charId}:${label}`, cast);

  // 弹药：二技能成功偷取攻速 +recover_each_cnt 发；三技能每次攻击消耗 5 发（描述），其余每次 1 发。
  const ammo = b['attack@trigger_time']! + (slot === 2 ? b.addtional_ammo_each ?? 0 : 0);
  const ammoPerAttack = slot === 3 ? 5 : 1;
  const hits = slot === 3 ? 5 : 1;
  const scale = b['attack@atk_scale']!;
  const probe = body(true, { scale, hits });
  const activeInterval = probe.stats.attackInterval;
  const attacks = Math.ceil(ammo / ammoPerAttack - 1e-9);

  // 模组特性：生命高于阈值时技力自然回复 +0.25/秒。特性每秒流失 1% 生命，天赋1每发弹药回复 6%。
  const bonus = trait['angel2_tr[e].sp_recovery_per_sec'] ?? 0;
  const token = resolveTokenTier((tokensJson as unknown as Record<string, TokenData>)[TARGET]!, ctx.operator, ctx.tier)!;
  // 天赋1轰炸：每发弹药一次判定，期望轰炸次数 = 发数 × prob。预计算的物理普通伤害（PRTS 天赋备注），过防。
  const bomb = (main: PhaseResult, perAttack: number) => side(main, true, '火力电台轰炸', { scale: radio.aoe_atk_scale!, hits: perAttack * radio.prob! },
    false, precomputed(separate));
  const cannonPart = (main: PhaseResult, hitsCount: number) => side(main, true, '投递坐标炮击', { scale: b['attack@cannon_atk_scale']!, hits: hitsCount }, true);
  const normal = body(false);
  const fullSkill = bomb(body(true, { scale, hits }), ammoPerAttack);

  // 代表时间轴：用部署时的面板（不含当时的叠层），叠层与限时属性在时间轴内部推算。同一次计算只推一次。
  const base0 = ctx.effectsAt?.(0) ?? e;
  const key = [ctx.skill.skillId, ctx.tier.chessId, ctx.tier.potentialRank, ctx.tier.attributes.atk, ctx.targetHp].join('|');
  const cache = ctx.effectsAt ? planCache.get(ctx.effectsAt) ?? new Map<string, Plan>() : undefined;
  if (ctx.effectsAt && cache && !planCache.has(ctx.effectsAt)) planCache.set(ctx.effectsAt, cache);
  let plan = cache?.get(key);
  if (plan && !plan.decisions.every(([k, probability, end, refunded]) => swiftRefundSucceeds(k, probability, end) === refunded)) plan = undefined;
  if (!plan) {
    const panel = (active: boolean, time: number, counts: number[]) => stats({ ...ctx.tier.attributes, baseAttackTime: interval(active) }, [
      ...base0.stats, ...(active ? base0.skillStats : []), ...base0.timedStats.filter(x => time < x.until).map(x => x.modifier),
      ...base0.stacks.map((s, i) => ({ ...s.modifier, value: s.modifier.value * (counts[i] ?? 0) })), ...mods(active)]).attackInterval;
    plan = planCycles({ cost: Math.max(base0.spCostMin, ctx.level.spCost * base0.spCostScale), init: ctx.level.initSp + base0.initSp,
      rate: ctx.level.increment + base0.spRecovery, bonus, threshold: trait['angel2_tr[e].hp_ratio'] ?? 1, drain: trait.hp_ratio ?? 0,
      heal: radio.hp_ratio ?? 0, ammo, ammoPerAttack, refundSp: base0.skillEndSp, refundProb: base0.skillEndProbability,
      respawn: token.attributes.respawnTime, interval: panel, stacks: base0.stacks, expiries: base0.timedStats.map(x => x.until),
      normalDps: normal.dps, skillDps: fullSkill.dps, cannon: slot === 3 ? cannonPart(fullSkill, 1).components.filter(c => c.source.startsWith('cast:'))
        .reduce((n, c) => n + c.perHit * c.hitsPerAttack, 0) : 0, hp: ctx.targetHp ?? Infinity });
    cache?.set(key, plan);
  }
  // 时间轴到最后一个断点（plan.end）后不再重建，从这一刻起就要用稳定循环的参数。
  const beyond = ctx.elapsed >= plan.end - 1e-9;
  const spBonus = !bonus ? 0 : beyond ? plan.steadyBonus : plan.bonusAt(ctx.elapsed) ? bonus : 0;
  const battle: BattleEffects = { ...e, spRecovery: e.spRecovery + spBonus };
  const cannon = slot === 3 ? plan.cannonAt(ctx.elapsed) : 0;
  const skill = cannon > 0 ? cannonPart(fullSkill, cannon) : fullSkill;

  if (bonus) assumptions.push(`模组：生命高于 ${(trait['angel2_tr[e].hp_ratio']! * 100).toFixed(0)}% 时技力回复 +${bonus}/秒。按特性每秒流失 ${(trait.hp_ratio! * 100).toFixed(0)}% 生命、每消耗 1 发弹药回复 ${(radio.hp_ratio! * 100).toFixed(0)}% 推算，没有其他治疗。`);
  assumptions.push(
    `天赋1按她自己消耗的弹药触发：每发 ${(radio.prob! * 100).toFixed(0)}% 概率对 Boss 轰炸一次（${(radio.aoe_atk_scale! * 100).toFixed(0)}% 攻击力物理伤害），每次技能共 ${ammo} 发。`,
    `天赋2对她自己生效，隐藏势力拉特兰计入翻倍：攻击力 +${(pactAtk * 100).toFixed(0)}%。`);
  if (slot === 2) assumptions.push(`二技能：攻击范围内有友方干员可偷取 ${steal} 点攻速（最终加算），弹药 ${ammo} 发；基础攻击间隔 ${ctx.tier.attributes.baseAttackTime}${b.base_attack_time} 秒。普攻按缓存攻击力预计算，不触发弱点转换与概率加攻。`);
  if (slot === 3) assumptions.push(`三技能：投递坐标预设在 Boss 身旁 1.8 格内，开技时炮击一次（${(b['attack@cannon_atk_scale']! * 100).toFixed(0)}% 攻击力物理溅射，按普通伤害吃弱点与概率加攻；是否触发按攻击动作计的盟约与装备叠层未核实，未计）；技能结束收回坐标，${token.attributes.respawnTime} 秒后原格再部署，之后开技时在场才再炮击。`);
  if (slot === 1) assumptions.push('一技能自动开启、打完 8 发结束，不会主动关闭倾泻弹药。');

  return { normal, skill, lifecycle: 'ammo', duration: attacks * activeInterval, battle, breakpoints: [...plan.edges, plan.end].filter(Number.isFinite),
    assumptions };
});
