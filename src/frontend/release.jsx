import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  Button,
  Heading,
  Inline,
  Label,
  Lozenge,
  Select,
  SectionMessage,
  Spinner,
  Stack,
  Text,
  useProductContext,
} from '@forge/react';
import { invoke, requestTeamworkGraph } from '@forge/bridge';
import { RATE_LIMITED_TEXT, graphLimited, runBatch, selectForBatch } from '../core/batch.js';
import { collectGraph } from '../graph/collect.js';

// Release view page. Counts and the verdict line come from the resolver; this file lays them out.
// The map button drives the release batch, one run per work item.

const workItemAri = (cloudId, issueId) => (cloudId && issueId ? `ari:cloud:jira:${cloudId}:issue/${issueId}` : null);

// One full run for one work item of the version, as the panel makes it: prepare, the graph read in
// the browser when graph sources are on, then mapImpact. The resolvers check the item against the
// page's project and the version and take the account from the platform. Resolves to the number of
// graph calls made and whether any of them met a limit; throws when the run did not store a map.
const runOneFor = (cloudId, versionId) => async (item) => {
  const sent = { versionId, issueKey: item.key };
  const prepared = await invoke('releasePrepare', sent);
  if (!prepared || !prepared.ok) throw new Error((prepared && prepared.reason) || 'prepare');
  let graph;
  if (prepared.graph === 'on') {
    const ari = workItemAri(cloudId, prepared.issueId);
    if (ari) {
      const canaries = { ...(prepared.canaries || {}), notBrowsable: prepared.notBrowsable || [] };
      graph = await collectGraph(requestTeamworkGraph, ari, canaries);
    }
  }
  const calls = graph ? graph.calls : 0;
  const limited = graphLimited(graph);
  const result = await invoke('releaseMapImpact', { ...sent, graph });
  // A limited run still stores what it saw; the batch stops after it either way.
  if (!limited && (!result || result.state !== 'snapshot')) throw new Error((result && (result.reason || result.state)) || 'mapImpact');
  return { calls, limited };
};

const BUCKETS = [
  { id: 'mappedByYou', label: 'Mapped by you' },
  { id: 'stale', label: 'Stale' },
  { id: 'mappedBySomeoneElse', label: 'Mapped by someone else' },
  { id: 'notMapped', label: 'Not mapped' },
];

const failed = (text) => ({ ok: false, text });

const keysIn = (items, bucket) => (items || []).filter((item) => item.bucket === bucket);

const BucketList = ({ bucket, items }) => {
  const inBucket = keysIn(items, bucket.id);
  if (inBucket.length === 0) return null;
  return (
    <Stack space="space.050">
      <Heading size="small">{bucket.label}</Heading>
      <Inline space="space.100" shouldWrap>
        {inBucket.map((item) => (
          <Inline key={item.key} space="space.050" alignBlock="center">
            <Text>{item.key}</Text>
            {item.incomplete ? <Lozenge>Not checked</Lozenge> : null}
          </Inline>
        ))}
      </Inline>
    </Stack>
  );
};

const Counts = ({ buckets }) => (
  <Inline space="space.300" shouldWrap>
    {BUCKETS.map((bucket) => (
      <Stack key={bucket.id} space="space.050">
        <Heading size="medium">{String(buckets[bucket.id] || 0)}</Heading>
        <Text>{bucket.label}</Text>
      </Stack>
    ))}
  </Inline>
);

const BatchStatus = ({ batch }) => {
  if (!batch) return null;
  if (batch.running) {
    return (
      <Inline space="space.100" alignBlock="center">
        <Spinner size="small" />
        <Text>{`Mapped ${batch.done} of ${batch.total}`}</Text>
      </Inline>
    );
  }
  if (batch.reason === 'limited') {
    return (
      <SectionMessage appearance="warning">
        <Text>{RATE_LIMITED_TEXT}</Text>
      </SectionMessage>
    );
  }
  if (batch.reason === 'failed') {
    return (
      <SectionMessage appearance="error">
        <Text>{`Mapping stopped at ${batch.key} after ${batch.done} of ${batch.total}. Try again.`}</Text>
      </SectionMessage>
    );
  }
  return <Text>{`Mapped ${batch.done} of ${batch.total}`}</Text>;
};

const ReleaseView = ({ view, batch, onMapMissing }) => {
  const missing = selectForBatch(view.items);
  const running = Boolean(batch && batch.running);
  return (
    <Stack space="space.200">
      <Counts buckets={view.buckets} />
      <Text>{view.verdictText}</Text>
      {view.more ? <Text>{`Only the first ${view.total} items of this version are shown.`}</Text> : null}
      {BUCKETS.map((bucket) => (
        <BucketList key={bucket.id} bucket={bucket} items={view.items} />
      ))}
      <Inline>
        <Button
          appearance="primary"
          isDisabled={!onMapMissing || running || missing.length === 0}
          onClick={() => onMapMissing && onMapMissing(missing)}
        >
          Map missing items as me
        </Button>
      </Inline>
      <BatchStatus batch={batch} />
    </Stack>
  );
};

const App = () => {
  const context = useProductContext();
  const [versions, setVersions] = useState(null);
  const [versionId, setVersionId] = useState(null);
  const [view, setView] = useState(null);
  const [loading, setLoading] = useState(false);
  const [batch, setBatch] = useState(null);

  useEffect(() => {
    invoke('releaseVersions')
      .then(setVersions)
      .catch(() => setVersions(failed('The versions of this project could not be read. Try again.')));
  }, []);

  const loadView = (id) =>
    invoke('releaseView', { versionId: id })
      .then(setView)
      .catch(() => setView(failed('The items of this version could not be read. Try again.')));

  useEffect(() => {
    if (!versionId) return;
    setLoading(true);
    setView(null);
    setBatch(null);
    loadView(versionId).finally(() => setLoading(false));
  }, [versionId]);

  // Runs the selected items in order; earlier runs keep what they stored when the batch stops.
  const mapMissing = async (items) => {
    setBatch({ running: true, done: 0, total: items.length });
    let result;
    try {
      result = await runBatch({
        items,
        runOne: runOneFor(context && context.cloudId, versionId),
        onProgress: ({ done, total }) => setBatch({ running: true, done, total }),
      });
    } catch {
      result = { done: 0, total: items.length, reason: 'failed', key: items[0] && items[0].key };
    }
    setBatch({ running: false, done: result.done, total: result.total, reason: result.reason, key: result.key });
    await loadView(versionId);
  };

  if (!versions) return <Spinner />;
  if (!versions.ok) {
    return (
      <SectionMessage appearance="error">
        <Text>{versions.text}</Text>
      </SectionMessage>
    );
  }

  const options = versions.versions.map((version) => ({
    label: version.released ? `${version.name} (released)` : version.name,
    value: version.id,
  }));

  return (
    <Stack space="space.300">
      <Heading size="large">Release view</Heading>
      {options.length === 0 ? (
        <Text>This project has no versions.</Text>
      ) : (
        <Stack space="space.100">
          <Label labelFor="release-version">Version</Label>
          <Select
            inputId="release-version"
            options={options}
            value={options.find((option) => option.value === versionId) || null}
            onChange={(option) => setVersionId(option ? option.value : null)}
          />
        </Stack>
      )}
      {loading ? <Spinner /> : null}
      {view && !view.ok ? (
        <SectionMessage appearance="error">
          <Text>{view.text}</Text>
        </SectionMessage>
      ) : null}
      {view && view.ok ? <ReleaseView view={view} batch={batch} onMapMissing={context ? mapMissing : null} /> : null}
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
