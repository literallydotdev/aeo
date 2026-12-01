import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  testModelProfileFixture,
  testStageModelFixture,
} from '../models/profile-fixture';
import { copyFixtureConfig } from '../agents/__fixtures__/copy';
import { hostModels } from './host-models';
import type * as CopyModule from './copy';
import { CopyInputLimitError, validateCopyDraft } from './copy';
import { withCopy, writeReportCopy } from './loop';

// ============================================================================
// Copy never fails the pipeline: a writer request over the copy role's input
// limit after every trim is not asked again, and the report ships on its
// verified facts with an improvement note (qa-tech-2026-q4, 2026-12-01).
// The stage runner and the facts-only delivery are real; the writer and the
// verifier are scripted.
// ============================================================================

vi.mock('./copy', async (original) => {
  const fixtures = await import('../agents/__fixtures__/copy');

  return {
    ...(await original<typeof CopyModule>()),
    readSnapshot: () => Promise.resolve(fixtures.copyFixtureSnapshot),
    materializeCopyInputs: async () => {},
    validateCopyDraft: vi.fn(),
  };
});

const dirs: string[] = [];
beforeAll(() => {
  // The stage prepares an isolated Codex home; no session is started here.
  process.env.AI_GATEWAY_API_KEY = 'test-key';
});
afterEach(async () => {
  await Promise.all(
    dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

describe('Loop - writeReportCopy()', () => {
  it('should deliver the verified facts with an improvement note when the writer request exceeds the copy role input limit', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'aeo-copy-input-limit-'));

    dirs.push(dir);

    const factsOnly = { intro: 'QA captured 24 answers.' };

    vi.mocked(validateCopyDraft).mockResolvedValue({
      valid: true,
      outcome: 'valid',
      errors: [],
      copy: factsOnly,
      provenance: { kind: 'agent' },
      receipt: {},
    } as never);

    const inputs = {
      config: copyFixtureConfig,
      runId: 'run-1',
      configVersion: 1,
      grounding: null,
    };
    const ctx = await withCopy(
      {
        dir,
        brand: copyFixtureConfig.brand,
        answers: [],
        sections: copyFixtureConfig.sections.map((section) => section.key),
        stageModel: testStageModelFixture,
        internalModels: hostModels(testModelProfileFixture()),
        secrets: [],
        log: () => {},
      },
      inputs,
    );
    const draftCopy = vi.fn(() => Promise.reject(new CopyInputLimitError()));

    const { run, copy } = await writeReportCopy(
      { ...ctx, draftCopy, command: '/missing-implementer' },
      inputs,
      { force: true },
    );

    // Asked once: a request the role cannot carry is never asked again.
    expect(draftCopy).toHaveBeenCalledTimes(1);
    expect(run).toMatchObject({ ok: false, summary: { attempts: 0 } });
    expect(copy.copy).toEqual(factsOnly);
    expect(vi.mocked(validateCopyDraft).mock.calls[0]?.[0].draft).toMatchObject(
      { intro: [{ kind: 'fact', factId: 'aggregate:captured' }] },
    );
    expect(copy.quality).toMatchObject({
      needsImprovement: true,
      reviewRounds: 0,
    });
    expect(
      copy.quality?.issues.map(({ stage, code }) => `${stage}:${code}`),
    ).toEqual(['write:narrative_needs_improvement', 'write:copy_review']);
    expect(copy.quality?.issues[1]?.message).toContain(
      'writer model_input_limit',
    );
  });

  it('should still throw a writer failure a retry can change', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'aeo-copy-input-limit-'));

    dirs.push(dir);

    const inputs = {
      config: copyFixtureConfig,
      runId: 'run-1',
      configVersion: 1,
      grounding: null,
    };
    const ctx = await withCopy(
      {
        dir,
        brand: copyFixtureConfig.brand,
        answers: [],
        sections: copyFixtureConfig.sections.map((section) => section.key),
        stageModel: testStageModelFixture,
        internalModels: hostModels(testModelProfileFixture()),
        secrets: [],
        log: () => {},
      },
      inputs,
    );
    const draftCopy = vi.fn(() => Promise.reject(new Error('socket hang up')));

    await expect(
      writeReportCopy(
        { ...ctx, draftCopy, command: '/missing-implementer' },
        inputs,
        { force: true },
      ),
    ).rejects.toThrow('socket hang up');
  });
});
