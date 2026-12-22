import cytoscape from 'cytoscape';
import { invoke, router } from '@forge/bridge';
import { MAP_STYLE, hasRoom, mapCaption, mapElements, mapMessage, needsReread, nodeAction, viewStamp } from './map.js';

// Entry of the map panel: reads the same view as the list panel and draws it with Cytoscape.
// The view is read again on the panel's own Refresh button and when the panel is shown or focused.

const container = document.getElementById('cy');
const status = document.getElementById('status');

const say = (text) => {
  status.textContent = text || '';
};

const refreshButton = document.createElement('button');
refreshButton.type = 'button';
refreshButton.textContent = 'Refresh map';
status.parentNode.insertBefore(refreshButton, status);

let observer = null;
let graph = null;

// Removes the drawn map and its resize watcher, so a redraw starts from nothing.
const clear = () => {
  if (observer) {
    observer.disconnect();
    observer = null;
  }
  if (graph) {
    graph.destroy();
    graph = null;
  }
};

const draw = (snapshot) => {
  clear();
  const expanded = new Set();
  let cy = null;

  const create = () => {
    cy = cytoscape({
      container,
      elements: mapElements(snapshot, expanded),
      style: MAP_STYLE,
      layout: { name: 'preset', fit: true, padding: 24 },
      wheelSensitivity: 0.3,
      boxSelectionEnabled: false,
      autoungrabify: true,
    });
    graph = cy;

    cy.on('tap', 'node', async (event) => {
      const action = nodeAction(event.target.data());
      if (action.type === 'expand') {
        expanded.add(action.id);
        cy.batch(() => {
          cy.elements().remove();
          cy.add(mapElements(snapshot, expanded));
        });
        cy.fit(undefined, 24);
      } else if (action.type === 'open') {
        try {
          await router.open(action.url);
        } catch (error) {
          // The user closed the leave-site prompt or the browser refused; nothing to do.
        }
      }
    });
  };

  const watcher = new ResizeObserver(() => {
    if (observer !== watcher) return;
    const box = container.getBoundingClientRect();
    if (!hasRoom(box)) return;
    if (!cy) {
      create();
      return;
    }
    cy.resize();
    cy.fit(undefined, 24);
  });
  observer = watcher;
  watcher.observe(container);
};

let busy = false;
let lastReadAt;
let shown;
let round = 0;

// Reads the view and shows it. Without `force`, an unchanged view keeps the map as it is
// (opened groups included) and only the Loading line goes away.
const main = async ({ force = true } = {}) => {
  const mine = ++round;
  busy = true;
  lastReadAt = Date.now();
  refreshButton.disabled = true;
  say('Loading');
  let view;
  try {
    view = await invoke('readView');
  } catch (error) {
    view = { state: 'failed' };
  }
  if (mine !== round) return;
  busy = false;
  refreshButton.disabled = false;

  const stamp = viewStamp(view);
  const message = mapMessage(view);
  if (!force && stamp === shown && (message || graph || observer)) {
    say(message || mapCaption(view.snapshot));
    return;
  }
  shown = stamp;
  if (message) {
    clear();
    container.hidden = true;
    say(message);
    return;
  }
  container.hidden = false;
  say(mapCaption(view.snapshot));
  draw(view.snapshot);
};

const rereadIfDue = () => {
  const visible = document.visibilityState !== 'hidden';
  if (!needsReread({ busy, visible, lastReadAt, now: Date.now() })) return;
  main({ force: false });
};

refreshButton.addEventListener('click', () => {
  if (!busy) main({ force: true });
});
document.addEventListener('visibilitychange', rereadIfDue);
window.addEventListener('focus', rereadIfDue);

main();
