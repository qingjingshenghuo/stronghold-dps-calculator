import { expect, it } from 'vitest';
import type { BondData } from '../../engine/types';
import bonds from '../../data/generated/bonds.json';
import { assumedNotes } from './assumed';

const byId = new Map((bonds as BondData[]).map((b) => [b.bondId, b]));
const s = (bondId: string, activeChars: number, bandId?: string) => ({ bondId, stacks: 0, activeChars, ...(bandId ? { bandId } : {}) });

it('萨尔贡六人档只显示所选的强化效果', () => {
  const notes = (n: number, band?: string) => assumedNotes([s('sargonShip', n, band)], byId).join(' ');
  expect(notes(6)).toContain('位于流沙');
  expect(notes(6, 'band_sargon')).not.toContain('位于流沙');
  expect(notes(6, 'band_sargon')).toContain('攻击力');
  expect(notes(3, 'band_sargon')).toBe(notes(3));
});

it('按档位列出生效的假设', () => {
  expect(assumedNotes([s('kjeragShip', 3), s('arcaneShip', 2), s('raidShip', 0), s('yanShip', 3)], byId)).toEqual(['【谢拉格】默认敌人始终处于寒冷或冻结']);
  expect(assumedNotes([s('arcaneShip', 3)], byId)).toEqual(['【奥术】默认敌人已叠满法术抗性降低']);
  expect(assumedNotes([s('kjeragShip', 6)], byId)).toEqual(['【谢拉格】默认敌人始终处于寒冷或冻结']);
  expect(assumedNotes([s('kjeragShip', 6, 'band_kjerag2')], byId)).toContain('【谢拉格】仅统计干员输出，未计入不眠雪山的独立伤害');
});

it('叙拉古只在裁度的 6 人档说明异常状态，可按干员过滤', () => {
  expect(assumedNotes([s('siracusaShip', 6)], byId)).toEqual([]);
  expect(assumedNotes([s('siracusaShip', 6, 'band_siracusa')], byId)).toEqual(['【叙拉古】默认敌人始终处于 2 种以上异常状态']);
  expect(assumedNotes([s('kjeragShip', 3)], byId, () => false)).toEqual([]);
});
