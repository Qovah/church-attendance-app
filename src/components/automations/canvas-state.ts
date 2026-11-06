import type { Node } from '@xyflow/react'
import type { WorkflowNode } from '@/lib/automations/types'
export type CanvasNode = Node<{ definition: WorkflowNode }, 'workflow'>

/** Preserve measurements while reconciling saved definitions with the live canvas. */
export function reconcileCanvasNodes(
  definitions: WorkflowNode[],
  current: CanvasNode[],
  readOnly: boolean,
  selectedId: string | null,
): CanvasNode[] {
  const previous = new Map(current.map((node) => [node.id, node]))
  return definitions.map((definition) => {
    const old = previous.get(definition.id)
    return {
      ...old,
      id: definition.id,
      type: 'workflow',
      position: definition.position,
      data: old?.data.definition === definition ? old.data : { definition },
      selected: old?.selected ?? definition.id === selectedId,
      deletable: !readOnly && definition.kind !== 'entry',
      draggable: !readOnly,
    }
  })
}
