import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  Button,
  Heading,
  Inline,
  Label,
  Lozenge,
  RadioGroup,
  SectionMessage,
  Spinner,
  Stack,
  Text,
  Textfield,
  Toggle,
} from '@forge/react';
import { invoke } from '@forge/bridge';

// Coverage Doctor admin page. Every sentence about a source comes from the resolver; this file lays
// it out and runs the calls.

const STATE_APPEARANCE = {
  Seen: 'success',
  'Not permitted': 'removed',
  Unknown: 'moved',
  'Not checked': 'default',
};

const PURPOSE = {
  S3: 'Pick a work item that has a pull request.',
  S4: 'Pick a work item that has a deployment.',
  S5: 'Pick a work item that has a goal.',
};

const keysOf = (sources) => {
  const keys = {};
  for (const row of sources || []) keys[row.id] = row.canaryKey || '';
  return keys;
};

// Only fields the admin changed are sent, so a canary this admin cannot see stays as stored.
const changedCanaries = (sources, keys) => {
  const out = {};
  for (const row of sources || []) {
    if ((keys[row.id] || '') !== (row.canaryKey || '')) out[row.id] = keys[row.id] || '';
  }
  return out;
};

const SourceRow = ({ row, value, error, onChange }) => (
  <Stack space="space.100">
    <Heading size="small">{row.name}</Heading>
    <Text>{PURPOSE[row.id]}</Text>
    <Label labelFor={`canary-${row.id}`}>Canary work item key</Label>
    <Textfield
      id={`canary-${row.id}`}
      name={`canary-${row.id}`}
      value={value}
      placeholder={row.hidden ? 'Set, but not available to you' : 'e.g. PAY-3'}
      isInvalid={Boolean(error)}
      onChange={(event) => onChange(row.id, event.target.value)}
    />
    {error ? <Text>{error}</Text> : null}
    <Inline space="space.100" alignBlock="center">
      <Text>Your latest result:</Text>
      {row.result && row.result.state ? (
        <Lozenge appearance={STATE_APPEARANCE[row.result.state] || 'default'}>{row.result.state}</Lozenge>
      ) : null}
    </Inline>
    <Text>{row.result ? row.result.text : ''}</Text>
    {row.result && row.result.step ? <Text>{row.result.step}</Text> : null}
  </Stack>
);

const DEMO_SIZES = [
  { name: 'demo-size', value: '5', label: '5 linked items' },
  { name: 'demo-size', value: '12', label: '12 linked items' },
  { name: 'demo-size', value: '40', label: '40 linked items (24 links and 16 web links)' },
];

const DemoData = () => {
  const [projectKey, setProjectKey] = useState('');
  const [size, setSize] = useState('5');
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState(null);

  const create = async () => {
    setBusy(true);
    setOutcome(null);
    try {
      setOutcome(await invoke('createDemoData', { projectKey: projectKey.trim().toUpperCase(), size: Number(size) }));
    } catch (error) {
      setOutcome({ errorText: 'Demo data could not be created. Try again.' });
    }
    setBusy(false);
  };

  return (
    <Stack space="space.100">
      <Heading size="small">Demo data</Heading>
      <Label labelFor="demo-project">Project key</Label>
      <Textfield id="demo-project" name="demo-project" value={projectKey} onChange={(event) => setProjectKey(event.target.value)} />
      <Text>Size</Text>
      <RadioGroup name="demo-size" options={DEMO_SIZES} value={size} onChange={(event) => setSize(event.target.value)} />
      <Inline>
        <Button isDisabled={busy || !projectKey.trim()} onClick={create}>
          Create demo data
        </Button>
      </Inline>
      {busy ? <Spinner /> : null}
      {outcome && outcome.rootKey ? <Text>{`Start with ${outcome.rootKey}.`}</Text> : null}
      {outcome && Array.isArray(outcome.created) && outcome.created.length > 0 ? (
        <Text>{`Created: ${outcome.created.join(', ')}`}</Text>
      ) : null}
      {outcome && Array.isArray(outcome.notes) ? outcome.notes.map((note) => <Text key={note}>{note}</Text>) : null}
      {outcome && outcome.errorText ? (
        <SectionMessage appearance="error">
          <Text>{outcome.errorText}</Text>
        </SectionMessage>
      ) : null}
    </Stack>
  );
};

const App = () => {
  const [view, setView] = useState(null);
  const [keys, setKeys] = useState({});
  const [graph, setGraph] = useState('on');
  const [errors, setErrors] = useState({});
  const [message, setMessage] = useState(null);
  const [saving, setSaving] = useState(false);

  const show = (result) => {
    setView(result);
    if (result && result.ok) {
      setKeys(keysOf(result.sources));
      setGraph(result.graph);
    }
  };

  useEffect(() => {
    invoke('getSettings')
      .then(show)
      .catch(() => setView({ ok: false, text: 'Settings could not be read. Reload the page.' }));
  }, []);

  const save = async () => {
    setSaving(true);
    setMessage(null);
    setErrors({});
    try {
      const result = await invoke('saveSettings', { graph, canaries: changedCanaries(view.sources, keys) });
      if (result && result.ok) {
        show(result);
        setMessage({ appearance: 'success', text: 'Saved.' });
      } else {
        setErrors((result && result.errors) || {});
        setMessage({ appearance: 'error', text: (result && result.text) || 'Nothing was saved.' });
      }
    } catch (error) {
      setMessage({ appearance: 'error', text: 'Nothing was saved. Try again.' });
    }
    setSaving(false);
  };

  if (!view) return <Spinner />;
  if (!view.ok) {
    return (
      <SectionMessage appearance="error">
        <Text>{view.text}</Text>
      </SectionMessage>
    );
  }

  return (
    <Stack space="space.300">
      <Heading size="large">Coverage Doctor</Heading>
      <Text>
        Each graph source needs one canary work item that most users can open. When a source answers empty, the
        canary shows whether the person mapping can see that source at all.
      </Text>
      <Inline space="space.100" alignBlock="center">
        <Toggle id="graph-switch" isChecked={graph === 'on'} onChange={() => setGraph(graph === 'on' ? 'off' : 'on')} />
        <Label labelFor="graph-switch">Graph sources: pull requests, deployments and goals</Label>
      </Inline>
      {view.sources.map((row) => (
        <SourceRow
          key={row.id}
          row={row}
          value={keys[row.id] || ''}
          error={errors[row.id]}
          onChange={(id, value) => setKeys({ ...keys, [id]: value })}
        />
      ))}
      <Inline>
        <Button appearance="primary" isDisabled={saving} onClick={save}>
          Save
        </Button>
      </Inline>
      {message ? (
        <SectionMessage appearance={message.appearance}>
          <Text>{message.text}</Text>
        </SectionMessage>
      ) : null}
      <DemoData />
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
