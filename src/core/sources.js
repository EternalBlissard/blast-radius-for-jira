// The only five sources. Every other module reads this table; nothing else lists them.
// `scopes` must match manifest.yml (checked by sources.test.js).
export const SOURCES = [
  { id: 'S1', name: 'Issue links', api: 'jira', scopes: ['read:jira-work'] },
  { id: 'S2', name: 'Confluence pages and other remote links', api: 'jira', scopes: ['read:jira-work'] },
  {
    id: 'S3',
    name: 'Pull requests',
    api: 'graph',
    field: 'jiraWorkItemLinkedExternalPullRequests',
    scopes: ['read:graph:issue:jira', 'read:graph:pull-request:external'],
  },
  {
    id: 'S4',
    name: 'Deployments',
    api: 'graph',
    field: 'jiraWorkItemLinkedExternalDeployments',
    scopes: ['read:graph:issue:jira', 'read:graph:deployment:external'],
  },
  {
    id: 'S5',
    name: 'Goals',
    api: 'graph',
    field: 'jiraWorkItemGoals',
    scopes: ['read:graph:issue:jira', 'read:graph:goal:atlassian'],
  },
];

export const GRAPH_SOURCES = SOURCES.filter((s) => s.api === 'graph');

// Limits from the design: 25 links verified per run, 25 items per graph page, 4 pages per source.
export const LINK_CAP = 25;
export const PAGE_SIZE = 25;
export const PAGE_CAP = 4;
