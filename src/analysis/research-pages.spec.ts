import { describe, expect, it } from 'vitest';
import type {
  AeoEvidenceChunk,
  AeoMatrixRow,
  AeoSurface,
  RetrievalCall,
  RetrievalLog,
} from '../schema';
import { deriveResearchPages } from './research-pages';

const brand = { domain: 'acme.example' };

const search = (
  resultUrls: string[] | null,
  resultsComplete = true,
): RetrievalCall => {
  return {
    kind: 'search',
    query: 'test-query',
    url: null,
    resultUrls,
    resultsComplete,
  };
};

const open = (url: string): RetrievalCall => {
  return {
    kind: 'open_page',
    query: null,
    url,
    resultUrls: [url],
    resultsComplete: false,
  };
};

type TestAnswer = {
  promptIdx?: number;
  surface?: AeoSurface;
  runIndex?: number;
  citedUrls?: string[];
  retrieval?: RetrievalLog;
  noOverview?: true;
};

/** A section of answers: each one a matrix row, and a chunk run carrying
 * its retrieval log. */
const sectionOf = (answers: TestAnswer[]) => {
  const matrix: AeoMatrixRow[] = [];
  const chunks = new Map<number, AeoEvidenceChunk>();

  for (const answer of answers) {
    const promptIdx = answer.promptIdx ?? 0;
    const surface = answer.surface ?? 'claude';
    const runIndex = answer.runIndex ?? 0;

    matrix.push({
      promptIdx,
      surface,
      runIndex,
      prospectMentioned: false,
      prospectPosition: 'absent',
      contextSnippet: null,
      competitors: [],
      citedUrls: answer.citedUrls ?? [],
      ...(answer.noOverview !== undefined && {
        noOverview: answer.noOverview,
      }),
    });

    const chunk = chunks.get(promptIdx) ?? {
      sectionKey: 'test-section',
      promptIdx,
      promptText: `Prompt ${promptIdx}`,
      runs: [],
    };
    chunks.set(promptIdx, chunk);
    chunk.runs.push({
      surface,
      runIndex,
      responseText: 'An answer.',
      ...(answer.retrieval !== undefined && { retrieval: answer.retrieval }),
    });
  }

  return { matrix, evidenceChunks: [...chunks.values()] };
};

const full = (calls: RetrievalCall[]): RetrievalLog => {
  return { exposure: 'full', calls };
};

describe('research-pages - deriveResearchPages()', () => {
  it('should count a page once per answer, however many calls touched it', () => {
    const result = deriveResearchPages(
      sectionOf([
        {
          citedUrls: ['https://press.example.org/review'],
          retrieval: full([
            search(['https://press.example.org/review/?utm_source=x']),
            search(['https://press.example.org/review']),
            open('https://press.example.org/review'),
            open('https://press.example.org/review#top'),
          ]),
        },
        {
          runIndex: 1,
          retrieval: full([search(['https://press.example.org/review'])]),
        },
      ]),
      brand,
    );

    expect(result.pages).toEqual([
      {
        url: 'https://press.example.org/review',
        brand: false,
        seenAnswers: 2,
        seenCompleteAnswers: 2,
        seenNotCitedAnswers: 1,
        openedAnswers: 1,
        citedAnswers: 1,
        promptIndices: [0],
        surfaces: ['claude'],
      },
    ]);
    expect(result.totals.searches).toBe(3);
    expect(result.totals.answersWithCompleteResults).toBe(2);
  });

  it('should total brand pages and the full-result answers that showed one', () => {
    const result = deriveResearchPages(
      sectionOf([
        {
          citedUrls: ['https://docs.acme.example/start'],
          retrieval: full([
            search([
              'https://docs.acme.example/start',
              'https://acme.example/pricing',
              'https://rival.example/',
            ]),
            open('https://acme.example/pricing'),
          ]),
        },
        {
          promptIdx: 1,
          surface: 'chatgpt',
          retrieval: full([search(['https://rival.example/'])]),
        },
      ]),
      brand,
    );

    expect(result.totals).toEqual({
      answers: 2,
      answersWithResults: 2,
      answersWithCompleteResults: 2,
      searches: 2,
      pagesSeen: 3,
      pagesOpened: 1,
      pagesCited: 1,
      brandPagesSeen: 2,
      brandPagesOpened: 1,
      brandPagesCited: 1,
      brandSeenCompleteAnswers: 1,
    });
    expect(
      result.pages.find((page) => page.url === 'https://rival.example')
        ?.surfaces,
    ).toEqual(['chatgpt', 'claude']);
  });

  it('should NOT count incomplete or unrecorded result sets as full results', () => {
    const result = deriveResearchPages(
      sectionOf([
        {
          // A cited-only result list proves the page was seen, nothing more.
          surface: 'chatgpt',
          retrieval: full([search(['https://press.example.org/a'], false)]),
        },
        {
          // A search with no recorded results hides what it returned.
          runIndex: 1,
          retrieval: full([
            search(['https://press.example.org/b']),
            search(null),
          ]),
        },
        {
          surface: 'codex',
          retrieval: { exposure: 'queries_only', calls: [search(null)] },
        },
        {
          surface: 'perplexity',
          citedUrls: ['https://press.example.org/c'],
          retrieval: { exposure: 'none', calls: [] },
        },
      ]),
      brand,
    );

    expect(result.totals).toMatchObject({
      answers: 4,
      answersWithResults: 2,
      answersWithCompleteResults: 0,
      searches: 4,
      pagesSeen: 2,
      brandSeenCompleteAnswers: 0,
    });
    expect(
      result.pages.map((page) => [
        page.url,
        page.seenAnswers,
        page.seenCompleteAnswers,
        page.seenNotCitedAnswers,
        page.citedAnswers,
      ]),
    ).toEqual([
      ['https://press.example.org/a', 1, 0, 0, 0],
      ['https://press.example.org/b', 1, 1, 1, 0],
      ['https://press.example.org/c', 0, 0, 0, 1],
    ]);
  });

  it('should count citations of an answer with no retrieval log and skip what is not a page', () => {
    const result = deriveResearchPages(
      sectionOf([
        {
          citedUrls: [
            'https://press.example.org/d',
            'https://vertexaisearch.cloud.google.com/grounding-api-redirect/abc',
          ],
        },
        { surface: 'google_ai_overview', noOverview: true },
      ]),
      brand,
    );

    expect(result.totals).toMatchObject({
      answers: 1,
      answersWithResults: 0,
      searches: 0,
      pagesCited: 1,
    });
    expect(result.pages.map((page) => page.url)).toEqual([
      'https://press.example.org/d',
    ]);
  });

  it('should cap the page list and still keep every brand page', () => {
    const others = Array.from(
      { length: 70 },
      (_, index) => `https://site-${String(index).padStart(2, '0')}.example/`,
    );
    const result = deriveResearchPages(
      sectionOf([
        { retrieval: full([search(others), open(others[0] ?? '')]) },
        {
          runIndex: 1,
          retrieval: full([search(others)]),
          citedUrls: ['https://acme.example/pricing'],
        },
      ]),
      brand,
    );

    expect(result.pages).toHaveLength(61);
    expect(result.pages[0]?.url).toBe('https://site-00.example');
    expect(result.pages.at(-1)).toMatchObject({
      url: 'https://acme.example/pricing',
      brand: true,
      citedAnswers: 1,
    });
    expect(result.omittedPages).toBe(10);
    expect(result.totals.pagesSeen).toBe(70);
  });
});
