import type {
  AeoLinkTargets,
  AeoMatrixRow,
  AeoOutreachTargets,
  AeoVisibility,
} from '../schema';
import { isGroundingRedirectUrl } from '../probes/grounding-urls';
import { isDomainCited } from './domain-match';
import {
  classifySource,
  sectionSourceClassifierConfig,
  type SourceClassifierConfig,
} from './source-classifier';
import { qualifiedCompetitorsForRow } from './qualified-competitors';

// ============================================================================
// Earned-media target lists (spec §7.3). Pure derivations over the matrix:
// earned domains cited in the answers a list selects, ranked by frequency,
// owned and competitor domains excluded. Human judgment decides what to
// pursue; these only surface the candidates.
//   outreach  the client is absent and a competitor is named: the
//             citation-gap → digital PR hit list
//   link      the client is named but none of its pages is cited: the sites
//             that already talk about the client, to get its page linked
// ============================================================================

const maxTargets = 20;
const maxSampleUrls = 5;

type TargetSection = { key: string; visibility: AeoVisibility };

type DeriveEarnedTargetsOptions = {
  config: SourceClassifierConfig;
  rowQualifies: (row: AeoMatrixRow) => boolean;
};

const deriveEarnedTargets = (
  sections: readonly TargetSection[],
  { config, rowQualifies }: DeriveEarnedTargetsOptions,
): AeoOutreachTargets => {
  const targets = new Map<
    string,
    {
      citations: number;
      prompts: Set<string>;
      sampleUrls: Set<string>;
    }
  >();

  for (const section of sections) {
    const sectionConfig = sectionSourceClassifierConfig(
      config,
      section.visibility,
      sections,
    );

    for (const row of section.visibility.matrix) {
      if (!rowQualifies(row)) {
        continue;
      }

      for (const url of row.citedUrls ?? []) {
        if (isGroundingRedirectUrl(url)) {
          continue;
        }

        const category = classifySource(url, sectionConfig);

        // Owned/competitor domains are not outreach targets; social threads
        // and encyclopedias are separate plays — earned media only.
        if (category !== 'earned') {
          continue;
        }

        let host: string;

        try {
          host = new URL(url).hostname.toLowerCase().replace(/^www\./, '');
        } catch {
          continue;
        }

        const entry = targets.get(host) ?? {
          citations: 0,
          prompts: new Set<string>(),
          sampleUrls: new Set<string>(),
        };
        targets.set(host, entry);
        entry.citations += 1;
        entry.prompts.add(`${section.key}:${row.promptIdx}`);

        if (entry.sampleUrls.size < maxSampleUrls) {
          entry.sampleUrls.add(url);
        }
      }
    }
  }

  return [...targets.entries()]
    .map(([domain, entry]) => ({
      domain,
      citations: entry.citations,
      prompts: [...entry.prompts].map((key) => {
        const idx = key.lastIndexOf(':');

        return {
          sectionKey: key.slice(0, idx),
          promptIdx: Number(key.slice(idx + 1)),
        };
      }),
      sampleUrls: [...entry.sampleUrls],
    }))
    .sort(
      (a, b) => b.citations - a.citations || a.domain.localeCompare(b.domain),
    )
    .slice(0, maxTargets);
};

export const deriveOutreachTargets = (
  sections: readonly TargetSection[],
  config: SourceClassifierConfig,
): AeoOutreachTargets => {
  return deriveEarnedTargets(sections, {
    config,
    rowQualifies: (row) =>
      !row.prospectMentioned && qualifiedCompetitorsForRow(row).length > 0,
  });
};

/**
 * deriveLinkTargets lists the earned domains cited in answers that name the
 * client while citing no URL on its domain: the answer already trusts these
 * sites on the topic, so a link from them to the client's page is the
 * missing citation.
 */
export const deriveLinkTargets = (
  sections: readonly TargetSection[],
  config: SourceClassifierConfig,
): AeoLinkTargets => {
  return deriveEarnedTargets(sections, {
    config,
    rowQualifies: (row) =>
      row.prospectMentioned &&
      !isDomainCited(row.citedUrls ?? [], config.brandDomain),
  });
};
