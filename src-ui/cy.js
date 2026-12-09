import cytoscape from 'cytoscape';
import { invoke, router } from '@forge/bridge';
import { MAP_STYLE, hasRoom, mapElements, mapMessage, nodeAction } from './map.js';

// Entry of the map panel: reads the same view as the list panel and draws it with Cytoscape.

const container = document.getElementById('cy');
const status = document.getElementById('status');

const say = (text) => {
  status.textContent = text || '';
};

let observer = null;

const draw = (snapshot) => {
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

  if (observer) observer.disconnect();
  observer = new ResizeObserver(() => {
    const box = container.getBoundingClientRect();
    if (!hasRoom(box)) return;
    if (!cy) {
      create();
      return;
    }
    cy.resize();
    cy.fit(undefined, 24);
  });
  observer.observe(container);
};

const main = async () => {
  say('Loading');
  let view;
  try {
    view = await invoke('readView');
  } catch (error) {
    view = { state: 'failed' };
  }
  const message = mapMessage(view);
  if (message) {
    container.hidden = true;
    say(message);
    return;
  }
  say('');
  draw(view.snapshot);
};

main();
