import { describe, expect, it } from 'vitest';
import type { AeoVisibility } from '../schema';
import { deriveLinkTargets, deriveOutreachTargets } from './outreach';

const classifierConfig = {
  brandDomain: 'acme.example',
  competitorDomains: ['rival.example'],
};

type MatrixRow = AeoVisibility['matrix'][number];

const matrixRow = (overrides: Partial<MatrixRow>): MatrixRow => {
  return {
    promptIdx: 0,
    surface: 'chatgpt',
    prospectMentioned: false,
    prospectPosition: 'absent',
    contextSnippet: null,
    competitors: [],
    ...overrides,
  };
};

const section = (matrix: MatrixRow[], key = 'vector_search') => {
  const visibility: AeoVisibility = {
    prompts: [
      { text: 'Prompt 0', category: 'comparison' },
      { text: 'Prompt 1', category: 'comparison' },
    ],
    surfaces: ['chatgpt'],
    matrix,
    summary: {
      prospectShareOfVoice: 0,
      prospectCitationRate: 0,
      agentShareOfVoice: null,
      agentCitationRate: null,
      byModel: {},
      byCompetitor: [],
      topCompetitorDomain: null,
    },
  };
  return { key, visibility };
};

describe('outreach - deriveOutreachTargets()', () => {
  it('should surface earned domains cited where the client is absent and a competitor wins', () => {
    const targets = deriveOutreachTargets(
      [
        section([
          matrixRow({
            competitors: [{ domain: 'rival.example', mentioned: true }],
            citedUrls: [
              'https://press.example.com/best-vector-dbs',
              'https://www.rival.example/learn/', // competitor — excluded
              'https://acme.example/comparison', // owned — excluded
              'https://reddit.com/r/rag/x', // social — excluded
            ],
          }),
          matrixRow({
            promptIdx: 1,
            competitors: [{ domain: 'rival.example', mentioned: true }],
            citedUrls: ['https://press.example.com/best-vector-dbs'],
          }),
        ]),
      ],
      classifierConfig,
    );

    expect(targets).toEqual([
      {
        domain: 'press.example.com',
        citations: 2,
        prompts: [
          { sectionKey: 'vector_search', promptIdx: 0 },
          { sectionKey: 'vector_search', promptIdx: 1 },
        ],
        sampleUrls: ['https://press.example.com/best-vector-dbs'],
      },
    ]);
  });

  it('should ignore runs where the client is mentioned or nobody else is', () => {
    const targets = deriveOutreachTargets(
      [
        section([
          matrixRow({
            prospectMentioned: true,
            competitors: [{ domain: 'rival.example', mentioned: true }],
            citedUrls: ['https://press.example.com/a'],
          }),
          matrixRow({
            promptIdx: 1,
            competitors: [{ domain: 'rival.example', mentioned: false }],
            citedUrls: ['https://press.example.com/b'],
          }),
        ]),
      ],
      classifierConfig,
    );

    expect(targets).toEqual([]);
  });

  it('should count a newly qualified competitor as a competitor win', () => {
    const targets = deriveOutreachTargets(
      [
        section([
          matrixRow({
            mentionedBrands: [{ name: 'Third Rival', domain: 'third.example' }],
            qualifiedCompetitors: [
              { name: 'Third Rival', domain: 'third.example' },
            ],
            citedUrls: ['https://press.example.com/c'],
          }),
        ]),
      ],
      classifierConfig,
    );

    expect(targets.map((t) => t.domain)).toEqual(['press.example.com']);
  });

  it('should NOT count a raw platform mention or an explicitly excluded seed as a competitor win', () => {
    const raw = matrixRow({
      mentionedBrands: [
        { name: 'Chat Assistant', domain: 'assistant.example' },
      ],
      citedUrls: ['https://press.example.com/a'],
    });

    expect(
      deriveOutreachTargets(
        [
          section([
            raw,
            {
              ...raw,
              competitors: [{ domain: 'rival.example', mentioned: true }],
              qualifiedCompetitors: [],
            },
          ]),
        ],
        classifierConfig,
      ),
    ).toEqual([]);
  });

  it('should NOT let another section qualify an unrelated cited domain', () => {
    const first = section([
      matrixRow({
        qualifiedCompetitors: [
          { name: 'Third Rival', domain: 'third.example' },
        ],
        citedUrls: ['https://third.example/a'],
      }),
    ]);
    const second = section(
      [
        matrixRow({
          mentionedBrands: [{ name: 'Third Rival', domain: 'third.example' }],
          qualifiedCompetitors: [{ name: 'Agency', domain: 'agency.example' }],
          citedUrls: ['https://third.example/a', 'https://agency.example/a'],
        }),
      ],
      'agencies',
    );

    expect(
      deriveOutreachTargets([first, second], {
        ...classifierConfig,
        learned: {
          'third.example': 'competitor',
          'agency.example': 'competitor',
        },
      }),
    ).toEqual([
      {
        domain: 'third.example',
        citations: 1,
        prompts: [{ sectionKey: 'agencies', promptIdx: 0 }],
        sampleUrls: ['https://third.example/a'],
      },
    ]);
  });
});

describe('outreach - deriveLinkTargets()', () => {
  const linkConfig = {
    brandDomain: 'acme.example',
    competitorDomains: ['rival.example'],
  };

  it('should surface earned domains cited where the client is named but not linked', () => {
    const targets = deriveLinkTargets(
      [
        section([
          matrixRow({
            prospectMentioned: true,
            prospectPosition: 'listed',
            competitors: [{ domain: 'rival.example', mentioned: true }],
            citedUrls: [
              'https://press.example.org/best-file-stores',
              'https://rival.example/blog', // competitor — excluded
              'https://reddit.com/r/files/x', // social — excluded
            ],
          }),
          matrixRow({
            promptIdx: 1,
            prospectMentioned: true,
            prospectPosition: 'primary',
            citedUrls: ['https://www.press.example.org/best-file-stores'],
          }),
        ]),
      ],
      linkConfig,
    );

    expect(targets).toEqual([
      {
        domain: 'press.example.org',
        citations: 2,
        prompts: [
          { sectionKey: 'vector_search', promptIdx: 0 },
          { sectionKey: 'vector_search', promptIdx: 1 },
        ],
        sampleUrls: [
          'https://press.example.org/best-file-stores',
          'https://www.press.example.org/best-file-stores',
        ],
      },
    ]);
  });

  it('should NOT count answers that already link the client or leave it out', () => {
    const targets = deriveLinkTargets(
      [
        section([
          matrixRow({
            prospectMentioned: true,
            prospectPosition: 'primary',
            citedUrls: [
              'https://docs.acme.example/start',
              'https://press.example.org/a',
            ],
          }),
          matrixRow({
            promptIdx: 1,
            competitors: [{ domain: 'rival.example', mentioned: true }],
            citedUrls: ['https://press.example.org/b'],
          }),
        ]),
      ],
      linkConfig,
    );

    expect(targets).toEqual([]);
  });

  it('should exclude a competitor learned from the run and a grounding redirect', () => {
    const targets = deriveLinkTargets(
      [
        section([
          matrixRow({
            prospectMentioned: true,
            prospectPosition: 'listed',
            qualifiedCompetitors: [
              { name: 'Other Files', domain: 'other.example' },
            ],
            citedUrls: [
              'https://other.example/compare',
              'https://vertexaisearch.cloud.google.com/grounding-api-redirect/abc',
              'https://review.example.org/acme-files',
            ],
          }),
        ]),
      ],
      { ...linkConfig, learned: { 'other.example': 'competitor' } },
    );

    expect(targets.map((target) => target.domain)).toEqual([
      'review.example.org',
    ]);
  });
});
