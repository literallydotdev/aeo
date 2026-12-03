import {
  allSurfaces,
  type AeoEvidenceChunk,
  type AeoMatrixRow,
  type AeoResearchPages,
  type AeoSurface,
  type RetrievalLog,
} from '../schema';
import { isGroundingRedirectUrl } from '../report/core/grounding';
import { compareCodeUnits } from '../lib/compare';
import { citedUrlKey } from './answer-text';
import { urlIsOnDomain } from './domain-match';

// ============================================================================
// Research pages (report presentation, not scoring): per section, the pages
// its answers saw in search results, opened and cited, from the full
// retrieval logs the evidence chunks keep. Pure and deterministic. Built at
// snapshot assembly, outside the section result the bundle verifier
// recomputes, so adding it changes no verified byte.
//
// Seen needs a recorded result set. A cited-only list (ChatGPT) proves a page
// was seen, never that another was not; surfaces exposing queries or nothing
// record no result sets at all. So "not seen" and "seen, not cited" are only
// counted from full result lists.
// ============================================================================

// Enough for a page-level table; the totals count every page.
const maxPages = 60;
// A longer string is not a page anyone reads, and would bloat the snapshot.
const maxUrlLength = 2_048;

type ResearchSection = {
  matrix: readonly AeoMatrixRow[];
  evidenceChunks: readonly AeoEvidenceChunk[];
};

type PageTally = {
  brand: boolean;
  seen: number;
  seenComplete: number;
  seenNotCited: number;
  opened: number;
  cited: number;
  promptIndices: Set<number>;
  surfaces: Set<AeoSurface>;
};

/** What one answer did with each page, keyed by the citation dedupe key. */
type AnswerPages = {
  seen: Set<string>;
  seenComplete: Set<string>;
  opened: Set<string>;
  cited: Set<string>;
  searches: number;
  hasResults: boolean;
  hasCompleteResults: boolean;
};

const pageKeyOf = (url: string): string | null => {
  if (isGroundingRedirectUrl(url)) {
    return null;
  }

  const key = citedUrlKey(url);

  return key !== null && key.length <= maxUrlLength ? key : null;
};

const addPages = (target: Set<string>, urls: readonly string[]) => {
  for (const url of urls) {
    const key = pageKeyOf(url);

    if (key !== null) {
      target.add(key);
    }
  }
};

const answerPagesOf = (
  citedUrls: readonly string[],
  retrieval: RetrievalLog | undefined,
): AnswerPages => {
  const calls = retrieval?.calls ?? [];
  const searches = calls.filter((call) => call.kind === 'search');
  const seen = new Set<string>();
  const seenComplete = new Set<string>();
  const opened = new Set<string>();
  const cited = new Set<string>();

  addPages(cited, citedUrls);

  for (const call of calls) {
    if (call.kind !== 'search') {
      // fetch / open_page / find_in_page: the page the model opened.
      addPages(opened, call.url ? [call.url] : []);
      continue;
    }

    if (call.resultUrls === null) {
      continue;
    }

    addPages(seen, call.resultUrls);

    if (call.resultsComplete) {
      addPages(seenComplete, call.resultUrls);
    }
  }

  const pages: AnswerPages = {
    seen,
    seenComplete,
    opened,
    cited,
    searches: searches.length,
    hasResults: searches.some((call) => call.resultUrls !== null),
    // One search whose results went unrecorded or were cut to the cited
    // subset hides what it returned, so the answer's results are not full.
    hasCompleteResults:
      searches.length > 0 &&
      searches.every(
        (call) => call.resultUrls !== null && call.resultsComplete,
      ),
  };

  return pages;
};

const surfacePosition = new Map<string, number>(
  allSurfaces.map((surface, index) => [surface, index]),
);

// Built-in surfaces in their canonical order, custom ones after, by ID.
const compareSurfaces = (a: AeoSurface, b: AeoSurface): number => {
  return (
    (surfacePosition.get(a) ?? allSurfaces.length) -
      (surfacePosition.get(b) ?? allSurfaces.length) || compareCodeUnits(a, b)
  );
};

const runKey = (promptIdx: number, surface: string, runIndex: number) => {
  return `${promptIdx}|${surface}|${runIndex}`;
};

/**
 * deriveResearchPages tallies, per page, the answers in which it was seen in
 * search results, opened and cited, and the section totals behind them. The
 * retrieval log of each matrix row comes from its evidence chunk; a row with
 * none still counts its citations.
 */
export const deriveResearchPages = (
  section: ResearchSection,
  brand: { domain: string },
): AeoResearchPages => {
  const retrievalByRun = new Map<string, RetrievalLog>();

  for (const chunk of section.evidenceChunks) {
    for (const run of chunk.runs) {
      if (run.retrieval) {
        retrievalByRun.set(
          runKey(chunk.promptIdx, run.surface, run.runIndex),
          run.retrieval,
        );
      }
    }
  }

  const tallies = new Map<string, PageTally>();
  const totals = {
    answers: 0,
    answersWithResults: 0,
    answersWithCompleteResults: 0,
    searches: 0,
    brandSeenCompleteAnswers: 0,
  };

  for (const row of section.matrix) {
    if (row.noOverview) {
      continue;
    }

    const answer = answerPagesOf(
      row.citedUrls ?? [],
      retrievalByRun.get(runKey(row.promptIdx, row.surface, row.runIndex ?? 0)),
    );

    totals.answers += 1;
    totals.searches += answer.searches;

    if (answer.hasResults) {
      totals.answersWithResults += 1;
    }

    if (answer.hasCompleteResults) {
      totals.answersWithCompleteResults += 1;

      if ([...answer.seen].some((url) => urlIsOnDomain(url, brand.domain))) {
        totals.brandSeenCompleteAnswers += 1;
      }
    }

    const touched = new Set([
      ...answer.seen,
      ...answer.opened,
      ...answer.cited,
    ]);

    for (const url of touched) {
      const tally = tallies.get(url) ?? {
        brand: urlIsOnDomain(url, brand.domain),
        seen: 0,
        seenComplete: 0,
        seenNotCited: 0,
        opened: 0,
        cited: 0,
        promptIndices: new Set<number>(),
        surfaces: new Set<AeoSurface>(),
      };
      tallies.set(url, tally);

      const seenComplete = answer.seenComplete.has(url);
      const cited = answer.cited.has(url);

      tally.seen += answer.seen.has(url) ? 1 : 0;
      tally.seenComplete += seenComplete ? 1 : 0;
      tally.seenNotCited += seenComplete && !cited ? 1 : 0;
      tally.opened += answer.opened.has(url) ? 1 : 0;
      tally.cited += cited ? 1 : 0;
      tally.promptIndices.add(row.promptIdx);
      tally.surfaces.add(row.surface);
    }
  }

  const allPages = [...tallies.entries()].map(([url, tally]) => ({
    url,
    brand: tally.brand,
    seenAnswers: tally.seen,
    seenCompleteAnswers: tally.seenComplete,
    seenNotCitedAnswers: tally.seenNotCited,
    openedAnswers: tally.opened,
    citedAnswers: tally.cited,
    promptIndices: [...tally.promptIndices].sort((a, b) => a - b),
    surfaces: [...tally.surfaces].sort(compareSurfaces),
  }));

  const countPages = (
    predicate: (page: (typeof allPages)[number]) => boolean,
  ) => {
    return allPages.filter(predicate).length;
  };

  const ranked = [...allPages].sort(
    (a, b) =>
      b.seenAnswers + b.openedAnswers - (a.seenAnswers + a.openedAnswers) ||
      b.citedAnswers - a.citedAnswers ||
      compareCodeUnits(a.url, b.url),
  );
  const pages = ranked.filter((page, index) => index < maxPages || page.brand);

  const researchPages: AeoResearchPages = {
    totals: {
      ...totals,
      pagesSeen: countPages((page) => page.seenAnswers > 0),
      pagesOpened: countPages((page) => page.openedAnswers > 0),
      pagesCited: countPages((page) => page.citedAnswers > 0),
      brandPagesSeen: countPages((page) => page.brand && page.seenAnswers > 0),
      brandPagesOpened: countPages(
        (page) => page.brand && page.openedAnswers > 0,
      ),
      brandPagesCited: countPages(
        (page) => page.brand && page.citedAnswers > 0,
      ),
    },
    pages,
    omittedPages: allPages.length - pages.length,
  };

  return researchPages;
};
