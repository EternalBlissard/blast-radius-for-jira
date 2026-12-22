# Blast Radius for Jira

## What it is

Blast Radius is a Forge app for Jira. A panel on a work item maps what is linked to it from five sources: issue links, remote links, pull requests, deployments and goals. It also says which of those sources it could not see, instead of showing an empty list that looks like "nothing there".

## Install

[Install Blast Radius on your Jira site](https://developer.atlassian.com/console/install/9b0c455b-4abc-41ff-bec9-67e1ff641db0?signature=AYABeJyGWpWOiCt4f6wqPMrttkMAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBzyRZMDXjBWtrjavEJd8w%2FAAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDBBBaIpm9r4I0aTEBQIBEIA7R5I2OKCzS6Z4YGhsjwRPgBNvLSmHidW0DMfYQFNbwqQmtYtfgC6bjBOAGL4ctzC5NU9X2ax%2FmX5zhMoAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgH27JBoi863WBGDrL1467fWAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMxnMiFDcqY%2BAxEolfAgEQgDvlC%2BNCbhu%2BZF86X8D9H2LwTSC9CnLtReQ6nEle8RYEchND6Th6%2BgFcPLpAIaMu7I0nmEvIuBLVfff8tAAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAel0eMV7tViWnULfMVwjsvkAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAyeR65Dgn3g%2FA%2FbzO0CARCAO%2Bx8Zpfaw4NAMav7vCPRUPzubx%2B64b%2F3wF8qhzD4fVfSfJN3CDPLz%2BVDoH6ZWs%2FvcGhovhwT0gqfFLnAAgAAAAAMAAAQAAAAAAAAAAAAAAAAALX6o0q%2FZnIagKoiUdniUxz%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADIdLOwENFSojMAX7l3L%2Fg9i4vFphKviaANaABgpZNOyN%2BFxERnuhKIANhEWbaIvUCkEzHfgVvOJ8x%2BS7FHY40pKj5k%3D&product=jira)

The app asks for these scopes (from `manifest.yml`; the same table is in `src/core/sources.js`):

| Scope | Why |
|---|---|
| `read:jira-work` | Read issue links, remote links and work item details as the person mapping. |
| `write:jira-work` | Create the demo work items and links from Coverage Doctor (admin page only). Mapping never writes to Jira. |
| `storage:app` | Store each person's map and the Coverage Doctor settings. |
| `read:graph:issue:jira` | Ask the Teamwork Graph for the items linked to a work item. |
| `read:graph:pull-request:external` | Read linked pull requests from the graph. |
| `read:graph:deployment:external` | Read linked deployments from the graph. |
| `read:graph:goal:atlassian` | Read linked goals from the graph. |

Who can install: a site admin of a Jira Cloud site. The link asks you to pick the site and allow the scopes listed above; other users then see the panels on work items they can open.

## First run

1. Open Jira settings, Apps, Coverage Doctor.
2. Under Demo data, enter a project key and choose Create demo data. It creates a root work item, five linked work items (three blocked by the root, one of them done; one that blocks the root; one related) and a remote link on the root.
3. Open the work item "Blast Radius demo: start here".
4. In the Blast Radius panel, choose Map impact.

Pull requests, deployments and goals come from connected tools; the demo data does not create them. Until a canary is set for a graph source in Coverage Doctor, an empty answer from that source reads Unknown.

If the button fails, set up by hand:

1. Create a work item with the title "Blast Radius demo: start here" in a project you can browse.
2. Create other work items and link them to it (for example "blocks" and "is blocked by"). Add a remote link to the root.
3. In Coverage Doctor, give each graph source (Pull requests, Deployments, Goals) one canary work item that has a linked item of that kind and that most users can open, then choose Save. The same page has a switch that turns the graph sources off.
4. Open the root work item and choose Map impact.

## Reading the meter

Each source shows one of four states:

- Seen: the source answered for you.
- Not permitted: issue links only. Jira listed a link, then refused to let you read the linked work item. The item is drawn without its key or title.
- Unknown: a graph source answered empty and nothing proves it could have answered: no canary is set, or you cannot open the canary.
- Not checked: the call failed, was limited, was cut at a cap or was switched off, or the canary itself came back empty for you.

When a graph source answers empty, the app reads the canary item for that source. If the canary answers with data, the source line reads:

> Nothing found. Source reachable (canary {key} answered)

If the graph lists the canary's link but returns the record empty, the line reads, for example:

> Nothing found. Source reachable (canary {key} lists 1 pull request)

Graph sources add " · only what your access can open" to a Seen line.

The graph can also list a linked pull request or deployment and return its record empty. The source is then marked Not checked, with the step:

> Jira knows 1 pull request is linked but did not return it.

## Rovo

In Rovo chat, pick the agent **Blast Radius** by name, then ask, for example, "What breaks if this ships?" or "Which sources could not be seen?". It answers from the impact map you made for the work item, and from nothing else: it reads your own stored map through a read-only action and never calls the graph itself. Sources that were not seen are named with their next step. If you have no fresh map of your own, it says so instead of guessing. It cannot change anything in Jira.

## Release view

A project page, **Release view**, opened from the project's apps in the sidebar. Pick a version: its work items are sorted into Mapped by you, Stale, Mapped by someone else and Not mapped, with the counts of your own fresh maps on top. With **Map missing items as me**, items not mapped yet are mapped from the page, as you, one after another within the graph budget; the page shows how far it got and where it stopped.

## Privacy rules

- Your map is yours. Another person who opens the item sees only: "Mapped at {time} by another person. Refresh as me".
- Details expire after 24 hours. After that you see: "Mapped at {time}. Refresh".
- Graph data is fetched in your browser, as you. The server side never calls the graph.
- A person who cannot open a canary item never sees its key: "The check item for this source is not available to you. Ask a Jira admin".
- Coverage Doctor settings can be read and changed from the admin page only.

## Known limits

- One hop only: items linked to the work item, not items linked to those.
- Items you cannot open in connected tools do not appear and cannot be detected.
- Jira can leave out a link to a work item you cannot open. The panel says so under a Seen issue-links source: "Links to items you cannot open are not shown by Jira."
- A run reads at most 25 issue links, and at most 4 pages of 25 items per graph source. Past these caps the source is marked Not checked.
- Rate-limit handling has been tested with invented responses only; no limited response from the real graph has been observed.
- Pull requests and deployments: since 9 December the test site's graph has listed a linked pull request and a linked deployment but not returned their records, also for a pull request created on 21 December, while Jira's own Development section showed them. The panel then marks the source Not checked: "Jira knows 1 pull request is linked but did not return it." Pull request records were read live once, on 4 December; deployment handling (source S4) was tested with invented data only.
- Goals (source S5) was never seen live: no goal was linked on the test site. Goal handling was tested with invented data only.

## How it was built

Forge modules: `jira:issuePanel` (two panels, titled "Blast Radius" and "Blast Radius map probe"; the second draws the map), `jira:adminPage` (Coverage Doctor) and one resolver `function`. Storage is Forge key-value storage. The Blast Radius panel and Coverage Doctor use UI Kit; the map panel is a Custom UI resource using Cytoscape, built with `npm run build:ui`.

Run the tests with Node 22:

```
npm test
```
