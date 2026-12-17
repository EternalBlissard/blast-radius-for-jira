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
} from '@forge/react';
import { invoke } from '@forge/bridge';

// Release view page. Counts and the verdict line come from the resolver; this file lays them out.
// The map button is shown here and wired by the release batch.

const BUCKETS = [
  { id: 'mappedByYou', label: 'Mapped by you' },
  { id: 'stale', label: 'Stale' },
  { id: 'mappedBySomeoneElse', label: 'Mapped by someone else' },
  { id: 'notMapped', label: 'Not mapped' },
];

const MISSING = new Set(['stale', 'mappedBySomeoneElse', 'notMapped']);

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

const ReleaseView = ({ view, onMapMissing }) => {
  const missing = (view.items || []).filter((item) => MISSING.has(item.bucket));
  return (
    <Stack space="space.200">
      <Counts buckets={view.buckets} />
      <Text>{view.verdictText}</Text>
      {view.more ? <Text>{`Only the first ${view.total} items of this version are shown.`}</Text> : null}
      {BUCKETS.map((bucket) => (
        <BucketList key={bucket.id} bucket={bucket} items={view.items} />
      ))}
      <Inline>
        <Button appearance="primary" isDisabled={!onMapMissing || missing.length === 0} onClick={() => onMapMissing && onMapMissing(missing)}>
          Map missing items as me
        </Button>
      </Inline>
    </Stack>
  );
};

const App = () => {
  const [versions, setVersions] = useState(null);
  const [versionId, setVersionId] = useState(null);
  const [view, setView] = useState(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    invoke('releaseVersions')
      .then(setVersions)
      .catch(() => setVersions(failed('The versions of this project could not be read. Try again.')));
  }, []);

  useEffect(() => {
    if (!versionId) return;
    setLoading(true);
    setView(null);
    invoke('releaseView', { versionId })
      .then(setView)
      .catch(() => setView(failed('The items of this version could not be read. Try again.')))
      .finally(() => setLoading(false));
  }, [versionId]);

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
      {view && view.ok ? <ReleaseView view={view} /> : null}
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
