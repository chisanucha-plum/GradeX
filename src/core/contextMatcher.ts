import type { Assignment, ContextMapping, GradingBankData, Subject } from './types';

const MAX_CONTEXT_MAPPINGS = 100;

// Strips room prefixes such as "ม.4/5", "ม. 4/11", "ป.6/2", "ห้อง 2", "Room 3", "Class 1/2"
const ROOM_PREFIX_REGEX =
  /^(?:(?:ม\.|ป\.|ห้อง|room|class|sec(?:tion)?|กลุ่ม)\s*\d+(?:\/\d+)?[\s\-–:|]*)+/i;

// Strips trailing academic term/year markers such as "- 2/2569", "(1/2026)", "2/2569"
const TRAILING_TERM_REGEX = /[\s\-–:|]*(?:\(\s*)?\b[1-3]\/(?:25\d{2}|20\d{2})\b(?:\s*\))?$/i;

function normalizeWhitespace(raw: string): string {
  return raw.trim().replace(/\s+/g, ' ').toLowerCase();
}

/**
 * Normalizes a Classroom course title by removing room prefixes and trailing term numbers
 * so parallel sections of the same course share one matching key.
 */
export function normalizeCourseTitle(raw: string | null | undefined): string {
  if (!raw) return '';
  const collapsed = normalizeWhitespace(raw);
  if (!collapsed) return '';
  const stripped = collapsed
    .replace(ROOM_PREFIX_REGEX, '')
    .replace(TRAILING_TERM_REGEX, '')
    .replace(/^[\s\-–:|]+|[\s\-–:|]+$/g, '')
    .trim();
  return stripped || collapsed;
}

/** Normalizes a Classroom assignment title for consistent lookup keys. */
export function normalizeAssignmentTitle(raw: string | null | undefined): string {
  if (!raw) return '';
  return normalizeWhitespace(raw);
}

/** Builds normalized lookup keys for course-only and course+assignment mappings. */
export function buildContextKeys(
  courseTitle: string | null | undefined,
  assignmentTitle: string | null | undefined,
): { courseKey: string | null; pairKey: string | null } {
  const course = normalizeCourseTitle(courseTitle);
  const assignment = normalizeAssignmentTitle(assignmentTitle);
  const courseKey = course ? `course:${course}` : null;
  const pairKey =
    assignment && course
      ? `pair:${course}::${assignment}`
      : assignment
        ? `pair:::${assignment}`
        : null;
  return { courseKey, pairKey };
}

function findBestNameMatch<T extends { name: string }>(
  items: T[],
  normalizedTarget: string,
): T | null {
  if (!normalizedTarget) return null;
  let best: T | null = null;
  let bestScore = 0;

  for (const item of items) {
    const candidate = normalizeWhitespace(item.name);
    if (!candidate || candidate.length < 2) continue;
    if (normalizedTarget === candidate) {
      return item;
    }
    if (normalizedTarget.includes(candidate) || candidate.includes(normalizedTarget)) {
      const score = Math.min(candidate.length, normalizedTarget.length);
      if (score > bestScore) {
        bestScore = score;
        best = item;
      }
    }
  }
  return best;
}

export interface ContextMatchResult {
  subjectId: string;
  assignmentId?: string;
  source: 'remembered' | 'name';
}

function validateMappedSelection(
  mapping: ContextMapping | undefined,
  subjectMap: Map<string, Subject>,
  assignmentMap: Map<string, Assignment>,
): { subjectId: string; assignmentId?: string } | null {
  if (!mapping || !subjectMap.has(mapping.subjectId)) {
    return null;
  }
  if (mapping.assignmentId) {
    const asn = assignmentMap.get(mapping.assignmentId);
    if (asn && asn.subjectId === mapping.subjectId) {
      return { subjectId: mapping.subjectId, assignmentId: asn.id };
    }
  }
  return { subjectId: mapping.subjectId };
}

/**
 * Resolves the best Subject and optional Assignment for the active Classroom page:
 * 1. Remembered course+assignment pair mapping
 * 2. Remembered course mapping + name-matched assignment within that subject
 * 3. Direct name matching against subjects and assignments
 */
export function resolveContextMatch(
  bank: GradingBankData,
  courseTitle?: string | null,
  assignmentTitle?: string | null,
): ContextMatchResult | null {
  const { courseKey, pairKey } = buildContextKeys(courseTitle, assignmentTitle);
  if (!courseKey && !pairKey) {
    return null;
  }

  const subjectMap = new Map(bank.subjects.map((s) => [s.id, s]));
  const assignmentMap = new Map(bank.assignments.map((a) => [a.id, a]));
  const mappings = bank.preferences.contextMappings ?? {};
  const normalizedAssignment = normalizeAssignmentTitle(assignmentTitle);

  if (pairKey) {
    const exact = validateMappedSelection(mappings[pairKey], subjectMap, assignmentMap);
    if (exact) {
      if (exact.assignmentId !== undefined) {
        return { ...exact, source: 'remembered' };
      }
      const subjectAssignments = bank.assignments.filter((a) => a.subjectId === exact.subjectId);
      const matchedAsn = findBestNameMatch(subjectAssignments, normalizedAssignment);
      return {
        subjectId: exact.subjectId,
        ...(matchedAsn ? { assignmentId: matchedAsn.id } : {}),
        source: 'remembered',
      };
    }
  }

  if (courseKey) {
    const courseMapped = validateMappedSelection(mappings[courseKey], subjectMap, assignmentMap);
    if (courseMapped) {
      const subjectAssignments = bank.assignments.filter(
        (a) => a.subjectId === courseMapped.subjectId,
      );
      const matchedAsn = findBestNameMatch(subjectAssignments, normalizedAssignment);
      return {
        subjectId: courseMapped.subjectId,
        ...(matchedAsn ? { assignmentId: matchedAsn.id } : {}),
        source: 'remembered',
      };
    }
  }

  const normalizedCourse = normalizeCourseTitle(courseTitle);
  const matchedSubject = findBestNameMatch(bank.subjects, normalizedCourse);
  if (!matchedSubject) {
    return null;
  }

  const subjectAssignments = bank.assignments.filter((a) => a.subjectId === matchedSubject.id);
  const matchedAssignment = findBestNameMatch(subjectAssignments, normalizedAssignment);

  return {
    subjectId: matchedSubject.id,
    ...(matchedAssignment ? { assignmentId: matchedAssignment.id } : {}),
    source: 'name',
  };
}

/**
 * Records a user's manual Subject/Assignment selection for the current Classroom page context,
 * capping total stored entries so preferences remain compact.
 */
export function upsertContextMapping(
  existing: Record<string, ContextMapping> | undefined,
  courseTitle: string | null | undefined,
  assignmentTitle: string | null | undefined,
  selection: ContextMapping,
): Record<string, ContextMapping> {
  const { courseKey, pairKey } = buildContextKeys(courseTitle, assignmentTitle);
  const next: Record<string, ContextMapping> = { ...(existing ?? {}) };

  if (courseKey) {
    delete next[courseKey];
    next[courseKey] = { subjectId: selection.subjectId };
  }
  if (pairKey) {
    if (selection.assignmentId !== undefined) {
      delete next[pairKey];
      next[pairKey] = {
        subjectId: selection.subjectId,
        assignmentId: selection.assignmentId,
      };
    } else {
      delete next[pairKey];
    }
  }

  const keys = Object.keys(next);
  if (keys.length > MAX_CONTEXT_MAPPINGS) {
    const overflow = keys.length - MAX_CONTEXT_MAPPINGS;
    for (let i = 0; i < overflow; i += 1) {
      delete next[keys[i]];
    }
  }

  return next;
}
