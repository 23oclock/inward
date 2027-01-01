import type { InwardDB, InwardNode } from '@inward/core';
import { normalizeTitle } from '@inward/core';
import type { DerivedIndexesLike, NodePatch } from './types.ts';

function tokenizeText(text: string): string[] {
  if (!text) return [];
  const lower = text.toLowerCase();
  const tokens = new Set<string>();

  const wordMatches = lower.match(/[a-z0-9_-]+/g);
  if (wordMatches) {
    for (const w of wordMatches) {
      if (w) tokens.add(w);
    }
  }

  const cjkMatches = lower.match(/[\u4e00-\u9fff]/g);
  if (cjkMatches) {
    for (const ch of cjkMatches) {
      tokens.add(ch);
    }
  }

  return Array.from(tokens);
}

function addToSetMap(map: Map<string, Set<string>>, key: string, value: string): void {
  if (!key) return;
  let set = map.get(key);
  if (!set) {
    set = new Set();
    map.set(key, set);
  }
  set.add(value);
}

function removeFromSetMap(map: Map<string, Set<string>>, key: string, value: string): void {
  const set = map.get(key);
  if (!set) return;
  set.delete(value);
  if (set.size === 0) {
    map.delete(key);
  }
}

const EMPTY_SET: ReadonlySet<string> = new Set();

/**
 * Incrementally maintained derived indexes driven by `NodePatch[]`.
 */
export class DerivedIndexes implements DerivedIndexesLike {
  private readonly refIndex = new Map<string, Set<string>>();
  private readonly tagIndex = new Map<string, Set<string>>();
  private readonly journalIndex = new Map<string, string>();
  private readonly searchIndex = new Map<string, Set<string>>();

  rebuild(db: InwardDB): void {
    this.refIndex.clear();
    this.tagIndex.clear();
    this.journalIndex.clear();
    this.searchIndex.clear();

    for (const node of Object.values(db.nodes)) {
      this.indexNode(node);
    }
  }

  applyPatches(patches: NodePatch[], _db: InwardDB): void {
    for (const patch of patches) {
      if (patch.before) {
        this.unindexNode(patch.before);
      }
      if (patch.after) {
        this.indexNode(patch.after);
      }
    }
  }

  getBacklinkIds(targetIdOrTitle: string): ReadonlySet<string> {
    const byExact = this.refIndex.get(targetIdOrTitle);
    const byNorm = this.refIndex.get(normalizeTitle(targetIdOrTitle));
    if (byExact && byNorm && byExact !== byNorm) {
      const merged = new Set(byExact);
      for (const id of byNorm) merged.add(id);
      return merged;
    }
    return byExact ?? byNorm ?? EMPTY_SET;
  }

  getTagNodeIds(tag: string): ReadonlySet<string> {
    return this.tagIndex.get(normalizeTitle(tag)) ?? EMPTY_SET;
  }

  getJournalId(date: string): string | undefined {
    return this.journalIndex.get(date);
  }

  searchTokens(query: string): string[] {
    const tokens = tokenizeText(query);
    if (tokens.length === 0) return [];

    let intersection: Set<string> | null = null;
    for (const token of tokens) {
      const matches = this.searchIndex.get(token);
      if (!matches || matches.size === 0) return [];
      if (intersection === null) {
        intersection = new Set(matches);
      } else {
        for (const id of intersection) {
          if (!matches.has(id)) {
            intersection.delete(id);
          }
        }
        if (intersection.size === 0) return [];
      }
    }

    return intersection ? Array.from(intersection) : [];
  }

  private indexNode(node: InwardNode): void {
    if (node.deletedAt) return;

    for (const ref of node.refs ?? []) {
      addToSetMap(this.refIndex, normalizeTitle(ref), node.id);
    }
    for (const nodeRef of node.nodeRefs ?? []) {
      addToSetMap(this.refIndex, nodeRef, node.id);
    }
    for (const tag of node.tags ?? []) {
      addToSetMap(this.tagIndex, normalizeTitle(tag), node.id);
    }
    if (node.parentId === null && node.isJournal && node.journalDate) {
      this.journalIndex.set(node.journalDate, node.id);
    }
    for (const token of tokenizeText(node.content)) {
      addToSetMap(this.searchIndex, token, node.id);
    }
  }

  private unindexNode(node: InwardNode): void {
    if (node.deletedAt) return;

    for (const ref of node.refs ?? []) {
      removeFromSetMap(this.refIndex, normalizeTitle(ref), node.id);
    }
    for (const nodeRef of node.nodeRefs ?? []) {
      removeFromSetMap(this.refIndex, nodeRef, node.id);
    }
    for (const tag of node.tags ?? []) {
      removeFromSetMap(this.tagIndex, normalizeTitle(tag), node.id);
    }
    if (
      node.parentId === null &&
      node.isJournal &&
      node.journalDate &&
      this.journalIndex.get(node.journalDate) === node.id
    ) {
      this.journalIndex.delete(node.journalDate);
    }
    for (const token of tokenizeText(node.content)) {
      removeFromSetMap(this.searchIndex, token, node.id);
    }
  }
}
