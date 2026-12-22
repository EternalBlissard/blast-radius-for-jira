import React, { useEffect, useRef, useState } from 'react';
import ForgeReconciler, {
  Badge,
  Box,
  Button,
  DynamicTable,
  Heading,
  Inline,
  Link,
  Lozenge,
  SectionMessage,
  Spinner,
  Stack,
  Text,
  useProductContext,
  xcss,
} from '@forge/react';
import { invoke, requestTeamworkGraph } from '@forge/bridge';
import { panelState, GROUP_LIMIT } from './panelState.js';
import { verdictCounts } from '../core/impact.js';
import { collectGraph } from '../graph/collect.js';

// Work item panel, list form. Every sentence on screen comes from panelState; this file only lays
// it out and runs the calls. Button captions are keyed by the action codes panelState returns.

const ACTION_LABELS = {
  map: 'Map impact',
  refresh: 'Refresh',
  refreshAsMe: 'Refresh as me',
  retry: 'Retry',
  copy: 'Copy',
  showAll: 'Show all',
};

const STATE_APPEARANCE = {
  Seen: 'success',
  'Not permitted': 'removed',
  Unknown: 'moved',
  'Not checked': 'default',
};

const workItemAri = (context) => {
  const issueId = context && context.extension && context.extension.issue && context.extension.issue.id;
  if (!context || !context.cloudId || !issueId) return null;
  return `ari:cloud:jira:${context.cloudId}:issue/${issueId}`;
};

// Graph mode the stored snapshot was collected in, read from its S3 coverage reason. Used until a
// press in this session has asked prepare for the current mode.
const modeOfSnapshot = (view) => {
  const reason = view && view.snapshot && view.snapshot.coverage && view.snapshot.coverage.S3
    && view.snapshot.coverage.S3.reason;
  if (reason === 'noGraphBuild') return 'absent';
  if (reason === 'graphOff') return 'off';
  return 'on';
};

// Raw error text travels as `errorText`; panelState never shows it and hands it back for the log.
const failedView = (error) => ({ state: 'failed', errorText: String((error && error.message) || error) });

// Sends a failure's raw text to the Forge log. A failing log call must not disturb the panel.
const reportFailure = async (text) => {
  try {
    await invoke('report', { name: 'panel failed', value: text });
  } catch (error) {
    // Nothing more to do: the panel already shows the fallback sentence.
  }
};

const copyText = async (text) => {
  try {
    await navigator.clipboard.writeText(text);
  } catch (error) {
    // The sandbox may refuse clipboard access; the text stays on screen to copy by hand.
  }
};

const ActionButton = ({ action, onAction, appearance = 'primary' }) =>
  action ? (
    <Button appearance={appearance} onClick={() => onAction(action)}>
      {ACTION_LABELS[action]}
    </Button>
  ) : null;

// Wide enough for the names of the graph sources, the only ones whose label can run long.
const TAG_COLUMN = xcss({ minWidth: 'size.600' });

const Meter = ({ meter }) => (
  <Stack space="space.050">
    {meter.map((row) => (
      <Inline key={row.source} space="space.100" alignBlock="start">
        {/* Lozenges cut long text at 200px by default; a source name must be read in full. The
            minimum width stops a long label beside it from squeezing the tag into "Pull reque…". */}
        <Box xcss={TAG_COLUMN}>
          <Lozenge appearance={STATE_APPEARANCE[row.state] || 'default'} maxWidth="100%">
            {row.name}
          </Lozenge>
        </Box>
        {/* Label and caption share one column, so a long label wraps beside the tag, not under it. */}
        <Stack space="space.0">
          <Text>{row.label}</Text>
          {row.caption ? (
            <Text size="small" color="color.text.subtlest">
              {row.caption}
            </Text>
          ) : null}
        </Stack>
      </Inline>
    ))}
  </Stack>
);

const ItemRow = ({ row }) => {
  // `row.name` is the kind noun from toRow; a graph id is never shown.
  const name = row.key || row.title || row.name;
  const environment = row.environment && typeof row.environment.type === 'string' ? row.environment.type : null;
  return (
    <Inline space="space.100" alignBlock="center" shouldWrap>
      {row.phrase ? <Text>{row.phrase}</Text> : null}
      {row.url ? <Link href={row.url} openNewTab>{name}</Link> : <Text>{name}</Text>}
      {row.key && row.title ? <Text>{row.title}</Text> : null}
      {row.status ? <Lozenge>{row.status}</Lozenge> : null}
      {environment ? <Badge>{environment}</Badge> : null}
    </Inline>
  );
};

const Group = ({ group }) => {
  const [open, setOpen] = useState(false);
  const hidden = group.rows.every((row) => row.kind === 'hidden');
  const rows = group.collapsed && !open ? group.rows.slice(0, GROUP_LIMIT) : group.rows;
  return (
    <Stack space="space.050">
      <Inline space="space.100" alignBlock="center">
        <Heading size="xsmall">{group.label}</Heading>
        <Badge>{group.rows.length}</Badge>
      </Inline>
      {hidden ? null : rows.map((row) => <ItemRow key={`${row.source}:${row.id}`} row={row} />)}
      {!hidden && group.collapsed && !open ? (
        <Button appearance="subtle" onClick={() => setOpen(true)}>
          {ACTION_LABELS.showAll}
        </Button>
      ) : null}
    </Stack>
  );
};

const BlindSpots = ({ blindSpots, onAction }) => {
  if (blindSpots.length === 0) return null;
  const rows = blindSpots.map((spot) => ({
    key: spot.source,
    cells: [
      // The name sits in plain text, which wraps in a narrow column; the short state carries the colour.
      { key: 'source', content: <Text>{spot.name}</Text> },
      { key: 'state', content: <Lozenge appearance={STATE_APPEARANCE[spot.state] || 'default'}>{spot.state}</Lozenge> },
      { key: 'step', content: <Text>{spot.step ? spot.step.text : ''}</Text> },
      {
        key: 'action',
        content: spot.step && spot.step.action ? (
          <Button
            appearance="subtle"
            onClick={() => (spot.step.action === 'copy' ? copyText(spot.step.text) : onAction('collect'))}
          >
            {ACTION_LABELS[spot.step.action]}
          </Button>
        ) : null,
      },
    ],
  }));
  return <DynamicTable rows={rows} />;
};

const Body = ({ state, onAction }) => (
  <Stack space="space.200">
    {state.notice ? (
      <SectionMessage appearance="information">
        <Text>{state.notice}</Text>
      </SectionMessage>
    ) : null}
    <Text>{state.verdict}</Text>
    <Meter meter={state.meter} />
    {state.groups.map((group) => (
      <Group key={group.label} group={group} />
    ))}
    <BlindSpots blindSpots={state.blindSpots} onAction={onAction} />
    <Box>
      <ActionButton action={state.action} onAction={onAction} appearance="default" />
    </Box>
  </Stack>
);

const Panel = ({ state, onAction }) => {
  switch (state.kind) {
    case 'loading':
      return <Spinner />;
    case 'refused':
      return <Text>{state.message}</Text>;
    case 'none':
      return <ActionButton action={state.action} onAction={onAction} />;
    case 'other':
    case 'expired':
      return (
        <Stack space="space.100">
          <Text>{state.message}</Text>
          <Box>
            <ActionButton action={state.action} onAction={onAction} />
          </Box>
        </Stack>
      );
    case 'failed':
      return (
        <SectionMessage appearance="error">
          <Text>{state.message}</Text>
          {state.action ? <ActionButton action={state.action} onAction={onAction} appearance="default" /> : null}
        </SectionMessage>
      );
    case 'own':
    case 'jiraOnly':
      return <Body state={state} onAction={onAction} />;
    default:
      return null;
  }
};

const App = () => {
  const context = useProductContext();
  const [view, setView] = useState(null);
  const [loading, setLoading] = useState(true);
  const [mode, setMode] = useState(null);
  const [lastRun, setLastRun] = useState('read');

  const read = async () => {
    setLastRun('read');
    setLoading(true);
    try {
      setView(await invoke('readView'));
    } catch (error) {
      setView(failedView(error));
    }
    setLoading(false);
  };

  const collect = async () => {
    setLastRun('collect');
    setLoading(true);
    try {
      const prepared = await invoke('prepare');
      if (!prepared || !prepared.ok) {
        // The bare reason code is passed on; panelState matches it against the app's own codes.
        setView({ state: 'failed', reason: (prepared && prepared.reason) || 'prepare' });
      } else {
        setMode(prepared.graph);
        let graph;
        if (prepared.graph === 'on') {
          const ari = workItemAri(context);
          if (ari) {
            const canaries = { ...(prepared.canaries || {}), notBrowsable: prepared.notBrowsable || [] };
            graph = await collectGraph(requestTeamworkGraph, ari, canaries);
          }
        }
        const result = await invoke('mapImpact', { graph });
        // Canary keys are kept for this view only; a stored map read later is worded without them.
        setView(result && result.state === 'snapshot' ? { ...result, ctx: { canaryKeys: prepared.canaryKeys || {} } } : result);
      }
    } catch (error) {
      setView(failedView(error));
    }
    setLoading(false);
  };

  // First open reads what is stored; collecting waits for a press.
  useEffect(() => {
    read();
  }, []);

  // A failed read is retried as a read; every other press collects.
  const onAction = (action) => {
    if (action === 'retry' && lastRun === 'read') read();
    else collect();
  };

  // Each failed view is logged at most once, and only when its text is not one of the app's own codes.
  const logged = useRef(null);
  useEffect(() => {
    if (!view || view.state !== 'failed' || logged.current === view) return;
    logged.current = view;
    const { logText } = panelState(view, { verdictCounts });
    if (logText) reportFailure(logText);
  }, [view]);

  const graphMode = mode || modeOfSnapshot(view);
  const state = panelState(view, { verdictCounts, graphMode, loading: loading || !context });
  return <Panel state={state} onAction={onAction} />;
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
