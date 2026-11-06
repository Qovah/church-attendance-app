/** Preserve React Flow measurements across pointer changes and saved graph updates. */
import assert from 'node:assert/strict'
import { applyNodeChanges } from '@xyflow/react'
import { createNode } from '../src/lib/automations/catalog'
import { reconcileCanvasNodes } from '../src/components/automations/canvas-state'
const start = createNode('entry'),
  end = createNode('end', 1)
const definitions = [start, end]
let nodes = reconcileCanvasNodes(definitions, [], false, null)
nodes = applyNodeChanges(
  [
    { type: 'dimensions', id: start.id, dimensions: { width: 224, height: 149 } },
    { type: 'dimensions', id: end.id, dimensions: { width: 224, height: 112 } },
    { type: 'select', id: start.id, selected: true },
  ],
  nodes,
)
const initialMeasurements = nodes.map((node) => node.measured)
for (let frame = 0; frame < 40; frame++) {
  nodes = applyNodeChanges(
    [{ type: 'position', id: start.id, position: { x: frame * 4, y: frame * 2 }, dragging: true }],
    nodes,
  )
  assert.deepEqual(
    nodes.map((node) => node.measured),
    initialMeasurements,
    `frame ${frame} must preserve measured dimensions`,
  )
}
const persisted = definitions.map((node) =>
  node.id === start.id ? { ...node, position: { x: 156, y: 78 } } : node,
)
nodes = reconcileCanvasNodes(persisted, nodes, false, start.id)
assert.deepEqual(
  nodes.map((node) => node.measured),
  initialMeasurements,
  'committing the drag must not hide nodes for remeasurement',
)
assert.deepEqual(nodes[0]?.position, { x: 156, y: 78 }, 'final coordinates persist')
assert.equal(nodes[0]?.selected, true, 'selection remains intact')
nodes = reconcileCanvasNodes(
  persisted.map((node) => (node.id === start.id ? { ...node, label: 'Renamed start' } : node)),
  nodes,
  true,
  start.id,
)
assert.deepEqual(
  nodes.map((node) => node.measured),
  initialMeasurements,
  'config and read-only changes preserve measurements',
)
assert.equal(nodes[0]?.draggable, false)
assert.equal(nodes[0]?.data.definition.label, 'Renamed start')
console.info(
  'Canvas regression checks passed: measurements survive 40 drag frames, release, and definition edits.',
)
