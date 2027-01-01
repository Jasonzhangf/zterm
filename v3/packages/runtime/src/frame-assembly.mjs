/**
 * Single-writer `resource.client_buffer_frame_assembly` dumb PEP.
 *
 * Enforces:
 * - Atomic multi-chunk `buffer-sync` framing: any frame with `frameChunkCount > 1` is indivisible.
 * - Verifies contiguous `[frameStartIndex, frameEndIndex)` coverage before committing once.
 * - Records exact missing gap repair range (`pending -> dispatched` at most once per revision)
 *   without ever clearing local `appliedTruth`.
 * - Rejects stale or out-of-range chunks while keeping prior truth intact.
 * - `updateHead()` updates metadata only and never commits or repaints body lines.
 */

function isNonNegInt(value) {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function mergeSortedIntervals(intervals) {
  const sorted = [...intervals].sort((a, b) => a.start - b.start || a.end - b.end);
  const merged = [];
  for (const seg of sorted) {
    const prev = merged[merged.length - 1];
    if (prev && seg.start <= prev.end) {
      prev.end = Math.max(prev.end, seg.end);
    } else {
      merged.push({ start: seg.start, end: seg.end });
    }
  }
  return merged;
}

function findFirstGap(merged, frameStart, frameEnd) {
  let cursor = frameStart;
  for (const seg of merged) {
    if (seg.end <= cursor) {
      continue;
    }
    if (seg.start > cursor) {
      return { startIndex: cursor, endIndex: Math.min(seg.start, frameEnd) };
    }
    cursor = Math.max(cursor, seg.end);
    if (cursor >= frameEnd) {
      return null;
    }
  }
  if (cursor < frameEnd) {
    return { startIndex: cursor, endIndex: frameEnd };
  }
  return null;
}

function validateChunkEnvelope(chunk) {
  if (!chunk || typeof chunk !== "object") {
    return "INVALID_CHUNK_ENVELOPE";
  }
  if (
    !isNonNegInt(chunk.revision) ||
    !isNonNegInt(chunk.frameChunkIndex) ||
    !isNonNegInt(chunk.frameChunkCount) ||
    chunk.frameChunkCount === 0 ||
    !isNonNegInt(chunk.frameStartIndex) ||
    !isNonNegInt(chunk.frameEndIndex) ||
    !Array.isArray(chunk.lines)
  ) {
    return "INVALID_CHUNK_FIELDS";
  }
  if (chunk.frameStartIndex >= chunk.frameEndIndex) {
    return "INVALID_FRAME_RANGE";
  }
  if (chunk.frameChunkIndex >= chunk.frameChunkCount) {
    return "CHUNK_INDEX_OUT_OF_RANGE";
  }
  const resolvedStart =
    chunk.chunkStartIndex !== undefined
      ? chunk.chunkStartIndex
      : chunk.frameChunkCount === 1
        ? chunk.frameStartIndex
        : -1;
  if (!isNonNegInt(resolvedStart)) {
    return "MISSING_CHUNK_START_INDEX";
  }
  const resolvedEnd = resolvedStart + chunk.lines.length;
  if (chunk.chunkEndIndex !== undefined && chunk.chunkEndIndex !== resolvedEnd) {
    return "CHUNK_LENGTH_MISMATCH";
  }
  if (
    chunk.lines.length === 0 ||
    resolvedStart < chunk.frameStartIndex ||
    resolvedEnd > chunk.frameEndIndex
  ) {
    return "CHUNK_RANGE_OUT_OF_BOUNDS";
  }
  return null;
}

/**
 * Create a single-writer frame assembler instance.
 *
 * @param {{ initialRevision?: number, initialLines?: string[], initialStartIndex?: number }} [options]
 */
export function createFrameAssembler(options = {}) {
  const initialStart = options.initialStartIndex ?? 0;
  let appliedRevision = options.initialRevision ?? 0;
  let appliedStartIndex = initialStart;
  let appliedEndIndex = initialStart + (options.initialLines?.length ?? 0);
  let appliedLines = options.initialLines ? [...options.initialLines] : [];
  let commitCount = 0;

  let headMeta = null;
  let pendingFrames = new Map();
  let repairByRevision = new Map();

  function recordGap(revision, gap) {
    const existing = repairByRevision.get(revision);
    if (
      existing &&
      existing.startIndex === gap.startIndex &&
      existing.endIndex === gap.endIndex
    ) {
      return Object.freeze({ ...existing });
    }
    const next = {
      revision,
      startIndex: gap.startIndex,
      endIndex: gap.endIndex,
      status: "pending",
    };
    repairByRevision.set(revision, next);
    return Object.freeze({ ...next });
  }

  function rejectWithoutClearing(code, revision, repairRange = null) {
    return Object.freeze({
      applied: false,
      reason: code,
      revision,
      commitCount,
      appliedRevision,
      repairRange,
    });
  }

  /**
   * Update buffer-head metadata without modifying body lines or triggering a body commit.
   *
   * @param {{ revision: number, totalLines: number, cols: number, rows: number }} head
   */
  function updateHead(head) {
    if (
      !head ||
      !isNonNegInt(head.revision) ||
      !isNonNegInt(head.totalLines) ||
      !isNonNegInt(head.cols) ||
      !isNonNegInt(head.rows)
    ) {
      return Object.freeze({ updated: false, reason: "INVALID_BUFFER_HEAD", commitCount });
    }
    headMeta = Object.freeze({
      revision: head.revision,
      totalLines: head.totalLines,
      cols: head.cols,
      rows: head.rows,
    });
    return Object.freeze({ updated: true, head: headMeta, commitCount });
  }

  /**
   * Stage a `buffer-sync` chunk and atomically commit only once full contiguous coverage is reached.
   *
   * @param {{
   *   revision: number,
   *   frameChunkIndex: number,
   *   frameChunkCount: number,
   *   frameStartIndex: number,
   *   frameEndIndex: number,
   *   chunkStartIndex?: number,
   *   chunkEndIndex?: number,
   *   lines: string[]
   * }} chunk
   */
  function ingestChunk(chunk) {
    const validationErr = validateChunkEnvelope(chunk);
    if (validationErr !== null) {
      return rejectWithoutClearing(validationErr, chunk?.revision ?? -1, null);
    }

    if (chunk.revision < appliedRevision) {
      return rejectWithoutClearing("STALE_REVISION", chunk.revision, null);
    }

    const start =
      chunk.chunkStartIndex !== undefined ? chunk.chunkStartIndex : chunk.frameStartIndex;
    const end = start + chunk.lines.length;

    let frame = pendingFrames.get(chunk.revision);
    if (!frame) {
      frame = {
        revision: chunk.revision,
        frameStartIndex: chunk.frameStartIndex,
        frameEndIndex: chunk.frameEndIndex,
        frameChunkCount: chunk.frameChunkCount,
        chunks: new Map(),
      };
      pendingFrames.set(chunk.revision, frame);
    } else if (
      frame.frameStartIndex !== chunk.frameStartIndex ||
      frame.frameEndIndex !== chunk.frameEndIndex ||
      frame.frameChunkCount !== chunk.frameChunkCount
    ) {
      return rejectWithoutClearing("FRAME_ENVELOPE_MISMATCH", chunk.revision, null);
    }

    frame.chunks.set(chunk.frameChunkIndex, {
      start,
      end,
      lines: [...chunk.lines],
    });

    const segments = [...frame.chunks.values()].map((entry) => ({
      start: entry.start,
      end: entry.end,
    }));
    const merged = mergeSortedIntervals(segments);
    const gap = findFirstGap(merged, frame.frameStartIndex, frame.frameEndIndex);
    const countSatisfied = frame.chunks.size >= frame.frameChunkCount;

    if (gap !== null) {
      const repairRange = recordGap(chunk.revision, gap);
      return rejectWithoutClearing("GAP_IN_FRAME_COVERAGE", chunk.revision, repairRange);
    }
    if (!countSatisfied) {
      return rejectWithoutClearing("AWAITING_REMAINING_CHUNKS", chunk.revision, null);
    }

    const totalLen = frame.frameEndIndex - frame.frameStartIndex;
    const assembled = new Array(totalLen);
    for (const entry of frame.chunks.values()) {
      for (let i = 0; i < entry.lines.length; i += 1) {
        assembled[entry.start - frame.frameStartIndex + i] = entry.lines[i];
      }
    }

    appliedRevision = frame.revision;
    appliedStartIndex = frame.frameStartIndex;
    appliedEndIndex = frame.frameEndIndex;
    appliedLines = assembled;
    commitCount += 1;

    pendingFrames.delete(frame.revision);
    repairByRevision.delete(frame.revision);

    return Object.freeze({
      applied: true,
      reason: "ATOMIC_COMMIT",
      revision: appliedRevision,
      startIndex: appliedStartIndex,
      endIndex: appliedEndIndex,
      lines: Object.freeze([...appliedLines]),
      commitCount,
      repairRange: null,
    });
  }

  /**
   * Transition a revision's recorded gap repair range `pending -> dispatched` at most once.
   *
   * @param {number} revision
   */
  function markRepairDispatched(revision) {
    const existing = repairByRevision.get(revision);
    if (!existing) {
      return Object.freeze({ dispatched: false, reason: "NO_REPAIR_PENDING", repairRange: null });
    }
    if (existing.status === "dispatched") {
      return Object.freeze({
        dispatched: false,
        reason: "ALREADY_DISPATCHED",
        repairRange: Object.freeze({ ...existing }),
      });
    }
    existing.status = "dispatched";
    return Object.freeze({
      dispatched: true,
      reason: "DISPATCHED",
      repairRange: Object.freeze({ ...existing }),
    });
  }

  function getSnapshot() {
    const repairs = [...repairByRevision.values()].map((item) => Object.freeze({ ...item }));
    return Object.freeze({
      appliedRevision,
      appliedStartIndex,
      appliedEndIndex,
      appliedLines: Object.freeze([...appliedLines]),
      commitCount,
      headMeta,
      pendingRevisions: Object.freeze([...pendingFrames.keys()]),
      repairs: Object.freeze(repairs),
    });
  }

  return Object.freeze({
    updateHead,
    ingestChunk,
    markRepairDispatched,
    getSnapshot,
  });
}
