export type MentionInputRef = {
  /** 0.81: 'role' — @Role, written as the role's name. */
  kind: 'user' | 'channel' | 'role';
  id: string;
  start: number;
  end: number;
};

function isSourceRef(body: string, ref: MentionInputRef): boolean {
  return (
    (ref.kind === 'user' || ref.kind === 'channel' || ref.kind === 'role') &&
    typeof ref.id === 'string' &&
    !!ref.id &&
    Number.isInteger(ref.start) &&
    Number.isInteger(ref.end) &&
    ref.start >= 0 &&
    ref.end > ref.start &&
    ref.end <= body.length &&
    body[ref.start] === (ref.kind === 'channel' ? '#' : '@')
  );
}

export function validMentionRefs(body: string, refs: MentionInputRef[]): MentionInputRef[] {
  const ordered = refs.filter((ref) => isSourceRef(body, ref)).sort((a, b) => a.start - b.start);
  const valid: MentionInputRef[] = [];
  for (const ref of ordered) if (!valid.length || valid[valid.length - 1].end <= ref.start) valid.push(ref);
  return valid;
}

// Textarea changes are one replacement of the region between the unchanged prefix and suffix.
// A mention touched by that replacement loses its identity; it remains ordinary visible text.
export function rebaseMentionRefs(
  previous: string,
  next: string,
  refs: MentionInputRef[],
): MentionInputRef[] {
  if (previous === next) return validMentionRefs(next, refs);
  let start = 0;
  while (start < previous.length && start < next.length && previous[start] === next[start]) start++;
  let oldEnd = previous.length;
  let newEnd = next.length;
  while (oldEnd > start && newEnd > start && previous[oldEnd - 1] === next[newEnd - 1]) {
    oldEnd--;
    newEnd--;
  }
  const shift = newEnd - oldEnd;
  const retained = refs.flatMap((ref) => {
    const candidate =
      ref.end <= start
        ? ref
        : ref.start >= oldEnd
          ? { ...ref, start: ref.start + shift, end: ref.end + shift }
          : null;
    return candidate && next.slice(candidate.start, candidate.end) === previous.slice(ref.start, ref.end)
      ? [candidate]
      : [];
  });
  return validMentionRefs(next, retained);
}

export function mentionsForSentBody(
  sourceBody: string,
  sentBody: string,
  refs: MentionInputRef[],
): MentionInputRef[] {
  if (sentBody !== sourceBody.trim()) return [];
  const leading = sourceBody.length - sourceBody.trimStart().length;
  return validMentionRefs(sourceBody, refs)
    .filter((ref) => ref.start >= leading && ref.end <= leading + sentBody.length)
    .map((ref) => ({ ...ref, start: ref.start - leading, end: ref.end - leading }));
}

export function wrapMentionRefs(
  refs: MentionInputRef[],
  start: number,
  end: number,
  prefixLength: number,
  insertedLength: number,
): MentionInputRef[] {
  const change = insertedLength - (end - start);
  return refs.flatMap((ref) => {
    if (ref.end <= start) return [ref];
    if (ref.start >= end) return [{ ...ref, start: ref.start + change, end: ref.end + change }];
    if (ref.start >= start && ref.end <= end)
      return [{ ...ref, start: ref.start + prefixLength, end: ref.end + prefixLength }];
    return [];
  });
}
