import tokensJson from '../../../data/generated/tokens.json' with { type: 'json' };
import { battleEffects, type BattleEffects } from '../../effects/common.ts';
import { resolveTokenTier } from '../../operator-state.ts';
import type { StatModifier } from '../../stats.ts';
import type { PhaseResult, TokenData } from '../../types.ts';
import { castClock } from './batches/phase-07-09.ts';
import { defineRotation } from './rotation.ts';
import { isBlocked, phase, type PhaseOptions } from './shared.ts';

// 莫菲丝（自选干员，2026-12-02 实装）。机制来源：
// - 游戏数据 Kengxxiao/ArknightsGameData@9a71210：skill_table、character_table、battle_equip_table，
//   以及 zh_CN/gamedata/battle/buff_template_data.json 的 morphs_* 模板：
//   · morphs_t_2：卡尔顿被击倒（含堆叠层被打掉）时撞向随机敌人，命中后 damage_duration 秒内每 interval 秒
//     造成一次 damage_scale × 莫菲丝攻击力的法伤；该持续伤害在同一目标上只保留一份（maxStackCnt 1）。
//     撞击每跳、卡尔顿每次造成伤害都给目标叠 1 层永久「圆舞曲」（上限 max_stack_cnt）。
//   · morphs_t_2[pen]：莫菲丝对带「圆舞曲」的目标结算伤害时，固定法穿 = 层数 × pen_per_stack。
//   · morphs_t_1[token_dead]：被莫菲丝击倒的卡尔顿必定在原格重生（spawn_prob_morphs = 1）。
//   · morphs_e_002_tr（模组特性）：目标被自身召唤物阻挡时，莫菲丝的伤害倍率 ×atk_scale。
//   · morphs_s_2[damage_sleep] / [nightmare] / [nightmare_listener]：二技能期间自身伤害可伤害沉睡单位，
//     沉睡转为噩梦并在敌人所在格召唤 1 只卡尔顿；惊醒时以记录攻击力造成 wake_atk_scale 倍法伤。
// - PRTS https://prts.wiki/w/莫菲丝 技能备注：「噩梦持续时间固定6秒（与沉睡持续时间无关）」；
//   三技能「攻击溅射半径1.5，额外附带一次相同半径的、伤害自己的卡尔顿的独立溅射」。
// - 可被召唤物阻挡的 Boss 沿用渡桥模型的 PRTS 结论（char_4147_mitm.ts）：只有鳍占 1 挡；矩兽占 2 挡，
//   其余 Boss 不能阻挡。卡尔顿只有 1 挡，因此模组特性只对未开「未阻挡护盾」的鳍生效。
const GHOST = 'token_10073_morphs_ghost';
/** PRTS 技能2备注（非游戏数据）：噩梦持续时间固定 6 秒。 */
const NIGHTMARE_SECONDS = 6;
/** PRTS 术语「噩梦」（非游戏数据）：噩梦中受到相当于最大生命值 40% 的伤害会惊醒。 */
const EARLY_WAKE_HP_RATIO = .4;

/**
 * 一次二技能内开始入睡（之后必定惊醒一次）的期望次数，按逐次伤害精确递推。
 * 莫菲丝在开技后 0、T、2T… 攻击；卡尔顿每 g 秒攻击一次。目标清醒时每次伤害 p 概率入睡，噩梦 N 秒内的伤害不再判定。
 * ghostFirst：卡尔顿第一次攻击的时刻；null 表示开技时还没有卡尔顿，首次入睡时在 Boss 格召唤、g 秒后首次攻击。
 */
export function expectedSleeps(D: number, T: number, p: number, N: number, g: number, ghostFirst: number | null): number {
  const grid = (from: number, step: number) => { const out: number[] = []; for (let t = from; t < D - 1e-9; t += step) out.push(t); return out; };
  const morph = grid(0, T);
  const withGhost = (phase: number) => {
    const events = [...morph, ...grid(phase, g)].sort((x, y) => x - y);
    const f = new Array<number>(events.length + 1).fill(0);
    for (let i = events.length - 1; i >= 0; i--) {
      let j = i + 1;
      while (j < events.length && events[j]! < events[i]! + N - 1e-9) j++;
      f[i] = p * (1 + f[j]!) + (1 - p) * f[i + 1]!;
    }
    return { events, f };
  };
  if (ghostFirst !== null) return withGhost(ghostFirst).f[0]!;
  const h = new Array<number>(morph.length + 1).fill(0);
  for (let i = morph.length - 1; i >= 0; i--) {
    const { events, f } = withGhost(morph[i]! + g);
    const j = events.findIndex(t => t >= morph[i]! + N - 1e-9);
    h[i] = p * (1 + (j < 0 ? 0 : f[j]!)) + (1 - p) * h[i + 1]!;
  }
  return h[0]!;
}

export const morphsOverride = defineRotation((ctx, base) => {
  const e = base.battle ?? battleEffects();
  const slot = ctx.operator.skillIds.indexOf(ctx.skill.skillId) + 1;
  const b = ctx.level.blackboard.nums;
  const source = `skill:${ctx.skill.skillId}`;
  const crash = ctx.tier.talents.find(t => t.index === 1)?.blackboard.nums ?? {};
  const traitScale = ctx.tier.trait?.blackboard.nums.atk_scale ?? 1;
  const ghost = resolveTokenTier((tokensJson as unknown as Record<string, TokenData>)[GHOST]!, ctx.operator, ctx.tier)!;
  const cap = crash['morphs_t_2[penetrate].max_stack_cnt'] ?? 0;
  const penPerStack = crash.pen_per_stack ?? 0;
  const ticks = crash.interval ? Math.round(crash.damage_duration! / crash.interval) : 0;
  const ghostBlocks = (ctx.boss.bossId === 'boss_13' || ctx.boss.bossId === 'boss_16') && isBlocked(ctx.boss);
  const sleeps = slot === 2 && !ctx.boss.attributes?.immunities?.sleepImmune;
  const assumptions: string[] = [];

  const mods = (active: boolean): StatModifier[] => !active || slot === 1 ? [] : [
    { stat: 'atk', bucket: 'pct', value: b.atk!, source },
    ...(slot === 2 ? [{ stat: 'attackSpeed' as const, bucket: 'direct' as const, value: b.attack_speed!, source }] : []),
  ];
  const at = { elapsed: ctx.elapsed, damageEvents: ctx.damageEvents };
  // 本体攻击：一次攻击动作，接入逐击装备与按攻击触发的盟约（伊比利亚持续法伤、叙拉古隐匿、卡西米尔附带真伤）。
  const body = (active: boolean, opts: PhaseOptions = {}) => phase(ctx, e, { type: 'arts', active, ...at, ownerActions: 1, modifiers: mods(active), ...opts });
  // 撞击、惊醒等独立伤害：来源是莫菲丝（吃面板、增伤与法穿）。每段都触发「造成伤害时」的效果——奥术附伤、伊比利亚骨刺刀、
  // 天马之耀的附加伤害与动能单手弩的概率加攻（与赤刃明霄陈剑气同一口径）；不是攻击动作，不触发按攻击计的盟约与满层溅射。
  // 伊比利亚持续法伤按叠满常驻，已在本体攻击阶段计入，这里不重复。
  const separate: BattleEffects = { ...e, judgment: undefined, kazimierz: undefined, splash: undefined, dots: [] };
  const attach = (main: PhaseResult, part: PhaseResult, label: string, tag: string): PhaseResult => {
    const [first, ...rest] = part.components;
    const parts = [{ ...first!, label, source: tag }, ...rest.map(c => ({ ...c, label: `${label}·${c.label}` }))];
    return { ...main, components: [...main.components, ...parts], dps: main.dps + parts.reduce((n, c) => n + c.dps, 0) };
  };
  const side = (main: PhaseResult, active: boolean, label: string, opts: PhaseOptions) =>
    attach(main, phase(ctx, separate, { type: 'arts', active, ...at, modifiers: mods(active), ownerActions: 0, ...opts }), label, `talent:${ctx.operator.charId}:${label}`);
  // 卡尔顿用自己的面板（不吃自身练度映射与莫菲丝的技能加攻），只继承目标侧减抗与脆弱。
  const ghostEffects: BattleEffects = { ...battleEffects(), resReductionFixed: e.resReductionFixed, resShred: e.resShred,
    stats: e.stats.filter(s => s.source.includes('lethaniaShip')), modifiers: e.modifiers.filter(m => m.kind === 'fragile') };
  const ghostAttack = (main: PhaseResult) => attach(main,
    phase({ ...ctx, tier: { ...ctx.tier, attributes: ghost.attributes } }, ghostEffects, { type: 'arts', ownerActions: 0, damageEvents: ctx.damageEvents }),
    '卡尔顿攻击', `token:${GHOST}`);
  const ghostInterval = ghost.attributes.baseAttackTime; // 卡尔顿攻速 100，每次造成伤害叠 1 层「圆舞曲」。

  if (slot === 1) {
    // 单 Boss 场景没有敌人被击倒，场上不会出现卡尔顿：一技能只打 Boss，没有「击倒卡尔顿」叠层。
    // 技能是直接造成伤害，不是攻击动作：不触发按攻击计的盟约效果和「攻击时」的满层溅射（与 burstAttack: false 一致），
    // 奥术附伤、「造成伤害时」的概率加攻照常。
    const normal = body(false);
    const skill = phase(ctx, { ...e, splash: undefined }, { type: 'arts', active: true, ...at, ownerActions: 0, modifiers: mods(true), scale: b.base_atk_scale });
    assumptions.push('单 Boss 不会有敌人被击倒，场上没有卡尔顿：一技能只结算对 Boss 的伤害，不计击倒卡尔顿的增伤层数、撞击与法抗穿透。');
    return { normal, skill, lifecycle: 'instant', duration: 0, burst: true, burstAttack: false, assumptions };
  }

  const clock = castClock(ctx, e);
  const firstCast = clock.starts[0] ?? Infinity;
  const probe = body(true);
  const activeInterval = probe.stats.attackInterval;
  const D = ctx.level.duration;

  if (slot === 3) {
    // 三技能：开启时召唤 4 只卡尔顿；每次攻击的独立溅射打到 Boss 身旁的卡尔顿，累计伤害达到其生命值即击倒，
    // 被莫菲丝击倒必定原地重生（满血），并撞向 Boss。同一目标的撞击持续伤害只保留一份：两次击倒间隔不足
    // damage_duration 时按新的覆盖旧的（模型假设），旧的只跳完间隔内的部分。撞击伤害按技能期间的平均速率计。
    const knock = (atk: number, interval: number) => {
      const per = Math.max(1, Math.ceil(ghost.attributes.maxHp / (atk * b['attack@splash_atk_scale']!) - 1e-9));
      const gap = per * interval;
      return { per, gap, landed: Math.min(ticks, Math.max(0, Math.ceil(gap / crash.interval! - 1e-9) - 1)) };
    };
    const now = knock(probe.stats.atk, activeInterval);
    // 「圆舞曲」只在首轮技能里叠满：第 j 次击倒在 firstCast + j·gap，之后每 0.1 秒一跳、每跳 +1 层；
    // 鳍另有阻挡的卡尔顿每次攻击 +1 层。
    const tick = crash.interval!;
    const stacksAt = (t: number) => {
      if (t < firstCast - 1e-9) return 0;
      const since = t - firstCast;
      let n = ghostBlocks ? Math.floor(since / ghostInterval + 1e-9) : 0;
      const crashes = Math.min(Math.floor(D / now.gap + 1e-9), Math.floor(since / now.gap + 1e-9));
      for (let j = 1; j <= crashes && n < cap; j++) n += Math.min(now.landed, Math.floor((since - j * now.gap) / tick + 1e-9));
      return Math.min(cap, n);
    };
    // 时间轴只读取部署时给出的断点；开技后攻击力可能变化（如炎国短刀），因此列出 1–3 次攻击一击倒的全部候选跳点，
    // 重建时按当时的面板重新判定击倒节奏。攻速在技能中途变化时（如灵巧涡轮手套），跳点按部署时攻速列出，属近似。
    const candidates = [...new Set([1, 2, 3, now.per])].flatMap(per => {
      const { gap, landed } = knock(ghost.attributes.maxHp / per / b['attack@splash_atk_scale']!, activeInterval);
      const times: number[] = [];
      for (let j = 1; landed && times.length < cap; j++) for (let i = 1; i <= landed && times.length < cap; i++) times.push(firstCast + j * gap + i * tick);
      return times;
    });
    const ghostTimes = ghostBlocks ? Array.from({ length: cap }, (_, m) => firstCast + (m + 1) * ghostInterval) : [];
    const breakpoints = [firstCast, ...candidates, ...ghostTimes].filter(Number.isFinite).sort((x, y) => x - y);
    const present = ctx.elapsed >= firstCast - 1e-9;
    const pen = stacksAt(ctx.elapsed) * penPerStack;
    const scale = ghostBlocks && present ? traitScale : 1;
    let normal = body(false, { scale, resPenetrationFixed: pen });
    if (ghostBlocks && present) normal = ghostAttack(normal);
    let skill = body(true, { scale: b['attack@atk_scale']! * (ghostBlocks ? traitScale : 1), resPenetrationFixed: pen });
    skill = side(skill, true, '卡尔顿撞击', { scale: crash.damage_scale! * (ghostBlocks ? traitScale : 1), hits: now.landed / now.per, resPenetrationFixed: pen });
    if (ghostBlocks) skill = ghostAttack(skill);
    assumptions.push(
      `三技能召唤的卡尔顿站在 Boss 身旁 1.5 格内，被每次攻击的独立溅射命中（每次 ${Math.round(probe.stats.atk * b['attack@splash_atk_scale']!)}，卡尔顿生命 ${Math.round(ghost.attributes.maxHp)}），每 ${now.per} 次攻击击倒一次；击倒后原地满血重生并撞击 Boss，多只同时被击倒也只算一份撞击持续伤害（每次 ${now.landed} 跳，按技能期间平均速率计）。`,
      `「圆舞曲」层数永久保留：撞击每跳（每 0.1 秒）+1 层${ghostBlocks ? '，阻挡 Boss 的卡尔顿每次攻击 +1 层' : ''}，上限 ${cap} 层（每层无视 ${penPerStack} 法抗）。`,
      ghostBlocks
        ? '鳍只占 1 挡：首次开三技能后由卡尔顿阻挡，莫菲丝伤害按模组特性倍率，卡尔顿持续攻击 Boss。'
        : '该 Boss 不能被只有 1 挡的卡尔顿阻挡：卡尔顿不攻击 Boss，模组特性的阻挡倍率不生效。',
      '技能结束后卡尔顿留在场上、不被 Boss 击倒；Boss 击倒卡尔顿引起的额外撞击、溅射伤害增伤盟约对卡尔顿的影响未计入。');
    return { normal, skill, lifecycle: 'timed', duration: D, breakpoints, assumptions };
  }

  // 二技能。对免疫沉睡的 Boss 只是加攻加攻速（单 Boss，多目标不生效）。
  if (!sleeps) {
    assumptions.push('该 Boss 免疫沉睡：不会进入噩梦，场上也就没有卡尔顿；单 Boss 时同时攻击多个敌人不生效。');
    return { normal: body(false), skill: body(true), lifecycle: 'timed', duration: D, assumptions };
  }
  // 可沉睡的 Boss（矩兽）：每次伤害 sleep_prob 概率沉睡 → 技能期间转为噩梦 → 惊醒时 3 倍记录攻击力法伤。
  // 首次噩梦在 Boss 格召唤 1 只卡尔顿，它攻击 Boss（叠「圆舞曲」，技能期间同样有沉睡概率）。
  const p = b['attack@sleep_prob']!;
  // 卡尔顿出现时刻取首次入睡时刻的期望 T(1−p)/p（攻击在 0、T、2T…）。窗口结束远晚于出现时刻时（180 秒、击杀用时），
  // 卡尔顿伤害与出现时刻成线性关系，取期望近似不偏；只看开技后几秒的极短窗口会低估卡尔顿伤害。
  const ghostSpawn = firstCast + activeInterval * (1 - p) / p;
  const stacksAt = (t: number) => t < ghostSpawn - 1e-9 ? 0 : Math.min(cap, Math.floor((t - ghostSpawn) / ghostInterval + 1e-9));
  // 噩梦固定 6 秒，噩梦中受到 40% 最大生命的伤害会提前惊醒：按本干员技能期 DPS（含卡尔顿、不含法穿）估算实际时长。
  const nightmareDps = ghostAttack(probe).dps;
  const N = Math.min(NIGHTMARE_SECONDS, ctx.targetHp && nightmareDps > 0 ? EARLY_WAKE_HP_RATIO * ctx.targetHp / nightmareDps : NIGHTMARE_SECONDS);
  const sleepsFrom = (start: number) => expectedSleeps(D, activeInterval, p, N, ghostInterval, start <= firstCast + 1e-9 ? null : ghostInterval);
  // 惊醒在入睡 N 秒后：每轮期望惊醒次数均匀摊在 [开技 + N, 技能结束 + N)，技能结束后的部分记入非技能期，
  // 仍按技能期攻击力结算；迅捷快速重开时前后两轮的窗口可以重叠，分别计入。
  // 时间轴断点只列到 180 秒内开启的各轮；此后（击杀用时）不再逐轮平移，惊醒按每轮期望次数摊在技能期内。
  const listed = clock.starts.filter(s => s <= 180 + 1e-9);
  const horizon = listed.length ? Math.max(...listed.map(s => s + D + N)) : 0;
  const steady = ctx.elapsed >= horizon - 1e-9;
  const windowRate = listed.filter(s => ctx.elapsed >= s + N - 1e-9 && ctx.elapsed < s + D + N - 1e-9).reduce((r, s) => r + sleepsFrom(s) / D, 0);
  const breakpoints = [firstCast, ghostSpawn, ...Array.from({ length: cap }, (_, m) => ghostSpawn + (m + 1) * ghostInterval),
    ...listed.flatMap(s => [s + N, s + D + N])].filter(Number.isFinite).sort((x, y) => x - y);
  const present = ctx.elapsed >= ghostSpawn - 1e-9;
  const pen = stacksAt(ctx.elapsed) * penPerStack;
  const wake = (main: PhaseResult, rate: number) => rate > 0
    ? side(main, true, '噩梦惊醒', { scale: b['attack@wake_atk_scale']!, fixedInterval: 1 / rate, resPenetrationFixed: pen }) : main;
  let normal = body(false, { resPenetrationFixed: pen });
  if (present) normal = ghostAttack(normal);
  let skill = body(true, { resPenetrationFixed: pen });
  if (present) skill = ghostAttack(skill);
  normal = wake(normal, steady ? 0 : windowRate);
  skill = wake(skill, steady ? sleepsFrom(Infinity) / D : windowRate);
  assumptions.push(
    `该 Boss 可被沉睡：莫菲丝与卡尔顿在技能期间每次伤害 ${p * 100}% 概率使其入睡并转为噩梦（固定 ${NIGHTMARE_SECONDS} 秒，受到 40% 最大生命伤害提前惊醒，PRTS；本配置约 ${N.toFixed(1)} 秒），首轮技能期望惊醒 ${sleepsFrom(firstCast).toFixed(2)} 次，每次 ${b['attack@wake_atk_scale']! * 100}% 攻击力法伤；惊醒伤害从开技 ${N.toFixed(1)} 秒后开始，延续到技能结束后同样时长。提前惊醒只计本干员（含卡尔顿）的伤害。`,
    '首次噩梦在 Boss 格召唤 1 只卡尔顿，它不能阻挡矩兽但能攻击脚下的 Boss，每次攻击叠 1 层「圆舞曲」；卡尔顿不吃莫菲丝的技能加攻。');
  return { normal, skill, lifecycle: 'timed', duration: D, breakpoints, assumptions };
});
