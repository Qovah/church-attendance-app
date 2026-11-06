import { memo, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import {
  Background,
  BackgroundVariant,
  Controls,
  Handle,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  useNodesState,
} from '@xyflow/react'
import type { Edge, NodeProps, NodeTypes, XYPosition } from '@xyflow/react'
import {
  ArrowDown,
  Check,
  CircleAlert,
  GitBranch,
  GripVertical,
  Layers,
  List,
  Settings2,
  Trash2,
  X,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { NODE_CATALOG, createNode } from '@/lib/automations/catalog'
import { nodePorts } from '@/lib/automations/rules'
import { portSchema } from '@/lib/automations/types'
import type { NodeKind, Port, WorkflowGraph, WorkflowNode } from '@/lib/automations/types'
import { validateGraph } from '@/lib/automations/validation'
import { Choice, Field } from './fields'
import type { BuilderOptions } from './fields'
import { NodeEditor } from './node-editor'
import { WorkflowSettings } from './workflow-settings'
import { reconcileCanvasNodes } from './canvas-state'
import type { CanvasNode } from './canvas-state'
// oxlint-disable-next-line import/no-unassigned-import -- Canvas controls and handles require React Flow base styles.
import '@xyflow/react/dist/style.css'

const DRAG_TYPE = 'application/x-ghlc-workflow-node'

const WorkflowCard = memo(function WorkflowCard({ data, selected }: NodeProps<CanvasNode>) {
  const node = data.definition
  const item = NODE_CATALOG.find((entry) => entry.kind === node.kind)
  const ports = nodePorts(node)
  return (
    <div
      className={`w-56 rounded-xl border bg-card text-card-foreground shadow-sm transition-shadow ${selected ? 'border-primary shadow-md ring-2 ring-primary/15' : 'border-border'}`}
    >
      {node.kind !== 'entry' ? (
        <Handle
          type="target"
          position={Position.Top}
          className="!size-3 !border-2 !border-background !bg-primary"
        />
      ) : null}
      <div className="flex items-center justify-between gap-2 border-b px-4 py-2.5 text-[11px] font-medium text-muted-foreground">
        <span className="flex items-center gap-2">
          <GitBranch className="size-3.5" />
          {item?.label ?? node.kind}
        </span>
        <GripVertical className="size-3.5 opacity-40" />
      </div>
      <div className="px-4 py-3.5">
        <p className="text-sm font-medium">{node.label || item?.label}</p>
        <p className="mt-1.5 line-clamp-2 text-xs leading-relaxed text-muted-foreground">
          {node.kind === 'sms'
            ? node.message.slice(0, 80) || 'Write a message'
            : node.kind === 'task' || node.kind === 'notify'
              ? node.title || 'Add a title'
              : node.kind === 'wait'
                ? `Wait · ${node.mode}`
                : item?.description}
        </p>
      </div>
      {ports.length > 0 ? (
        <div className="relative flex border-t px-2 pb-3 pt-2">
          {ports.map((port, index) => (
            <div
              key={port}
              className="flex-1 text-center text-[10px] uppercase tracking-wider text-muted-foreground"
            >
              {port}
              <Handle
                id={port}
                type="source"
                position={Position.Bottom}
                style={{ left: `${((index + 0.5) / ports.length) * 100}%` }}
                className="!size-3 !border-2 !border-background !bg-primary"
              />
            </div>
          ))}
        </div>
      ) : null}
    </div>
  )
})
const nodeTypes: NodeTypes = { workflow: WorkflowCard }

type BuilderProps = {
  graph: WorkflowGraph
  onChange: (graph: WorkflowGraph) => void
  options: BuilderOptions
  toolbar?: ReactNode
  actions?: ReactNode
  readOnly?: boolean
}

function OutputConnections({
  graph,
  node,
  onConnect,
  readOnly,
}: {
  graph: WorkflowGraph
  node: WorkflowNode
  onConnect: (source: string, port: Port, target: string) => void
  readOnly: boolean
}) {
  return (
    <div className="flex flex-col gap-3">
      {nodePorts(node).map((port) => (
        <Field key={port} label={port}>
          {(id) => (
            <Choice
              id={id}
              disabled={readOnly}
              value={
                graph.edges.find((edge) => edge.source === node.id && edge.port === port)?.target ??
                ''
              }
              options={[
                { value: '', label: 'Not connected' },
                ...graph.nodes
                  .filter((target) => target.id !== node.id && target.kind !== 'entry')
                  .map((target) => ({ value: target.id, label: target.label || target.kind })),
              ]}
              onChange={(target) => onConnect(node.id, port, target)}
            />
          )}
        </Field>
      ))}
    </div>
  )
}

export function WorkflowBuilder(props: BuilderProps) {
  return (
    <ReactFlowProvider>
      <WorkflowWorkspace {...props} />
    </ReactFlowProvider>
  )
}

function WorkflowWorkspace({
  graph,
  onChange,
  options,
  toolbar,
  actions,
  readOnly = false,
}: BuilderProps) {
  const container = useRef<HTMLDivElement>(null)
  const { screenToFlowPosition } = useReactFlow<CanvasNode>()
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [panel, setPanel] = useState<'settings' | 'step' | 'outline' | 'validation' | null>(null)
  const [showPalette, setShowPalette] = useState(false)
  const [paletteDragging, setPaletteDragging] = useState(false)
  // React Flow's change handler retains measured dimensions, selection, and dragging
  // state. Reconstructing position-only nodes makes the graph hide to remeasure.
  const selectedRef = useRef<string | null>(null)
  const [initialNodes] = useState(() => reconcileCanvasNodes(graph.nodes, [], readOnly, null))
  const [nodes, setNodes, applyCanvasChanges] = useNodesState<CanvasNode>(initialNodes)
  useEffect(() => {
    setNodes((current) => reconcileCanvasNodes(graph.nodes, current, readOnly, selectedRef.current))
  }, [graph.nodes, readOnly, setNodes])
  useEffect(() => {
    const onEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        selectedRef.current = null
        setNodes((current) =>
          current.map((node) => (node.selected ? { ...node, selected: false } : node)),
        )
        setPanel(null)
        setSelectedId(null)
        setShowPalette(false)
      }
    }
    window.addEventListener('keydown', onEscape)
    return () => window.removeEventListener('keydown', onEscape)
  }, [setNodes])

  const selected = graph.nodes.find((node) => node.id === selectedId)
  const errors = useMemo(() => validateGraph(graph), [graph])
  const edges: Edge[] = useMemo(
    () =>
      graph.edges.map((edge) => ({
        id: edge.id,
        source: edge.source,
        target: edge.target,
        sourceHandle: edge.port,
        label: edge.port,
        type: 'smoothstep',
        deletable: !readOnly,
      })),
    [graph.edges, readOnly],
  )
  const chooseNode = (id: string) => {
    selectedRef.current = id
    setNodes((current) =>
      current.map((node) =>
        node.selected === (node.id === id) ? node : { ...node, selected: node.id === id },
      ),
    )
    setSelectedId(id)
    setPanel('step')
    setShowPalette(false)
  }
  const closePanel = () => {
    selectedRef.current = null
    setNodes((current) =>
      current.map((node) => (node.selected ? { ...node, selected: false } : node)),
    )
    setPanel(null)
    setSelectedId(null)
  }
  const addNode = (kind: NodeKind, position?: XYPosition) => {
    if (readOnly) return
    const rect = container.current?.getBoundingClientRect()
    const next = createNode(kind, graph.nodes.length)
    next.position =
      position ??
      (rect
        ? screenToFlowPosition({
            x: rect.left + rect.width / 2 - 112,
            y: rect.top + rect.height / 2 - 60,
          })
        : next.position)
    onChange({ ...graph, nodes: [...graph.nodes, next] })
    chooseNode(next.id)
  }
  const removeNode = (id: string) => {
    if (readOnly || graph.nodes.find((node) => node.id === id)?.kind === 'entry') return
    onChange({
      ...graph,
      nodes: graph.nodes.filter((node) => node.id !== id),
      edges: graph.edges.filter((edge) => edge.source !== id && edge.target !== id),
    })
    closePanel()
  }
  const updateNode = (next: WorkflowNode) => {
    if (!readOnly)
      onChange({ ...graph, nodes: graph.nodes.map((node) => (node.id === next.id ? next : node)) })
  }
  const connect = (source: string, port: Port, target: string) => {
    if (readOnly) return
    const remaining = graph.edges.filter((edge) => !(edge.source === source && edge.port === port))
    onChange({
      ...graph,
      edges: target ? [...remaining, { id: crypto.randomUUID(), source, target, port }] : remaining,
    })
  }
  return (
    <div ref={container} className="relative isolate size-full min-h-0 overflow-hidden bg-muted/30">
      <section aria-label="Workflow canvas" className="absolute inset-0">
        <ReactFlow<CanvasNode>
          onDragOver={(event) => {
            if (!readOnly && event.dataTransfer.types.includes(DRAG_TYPE)) {
              event.preventDefault()
              event.dataTransfer.dropEffect = 'copy'
            }
          }}
          onDrop={(event) => {
            event.preventDefault()
            setPaletteDragging(false)
            const kind = NODE_CATALOG.find(
              (item) => item.kind === event.dataTransfer.getData(DRAG_TYPE),
            )?.kind
            if (kind && kind !== 'entry')
              addNode(kind, screenToFlowPosition({ x: event.clientX, y: event.clientY }))
          }}
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          fitView
          fitViewOptions={{ padding: 0.4, maxZoom: 0.9 }}
          minZoom={0.2}
          maxZoom={1.5}
          deleteKeyCode={readOnly ? null : ['Backspace', 'Delete']}
          nodesConnectable={!readOnly}
          onPaneClick={closePanel}
          onNodeClick={(_, node) => chooseNode(node.id)}
          onNodeDragStart={(_, node) => {
            selectedRef.current = node.id
            setSelectedId(node.id)
          }}
          onNodeDragStop={(_, node, dragged) => {
            if (readOnly) return
            const positions = new Map(
              (dragged.length ? dragged : [node]).map((item) => [item.id, item.position]),
            )
            onChange({
              ...graph,
              nodes: graph.nodes.map((definition) => {
                const position = positions.get(definition.id)
                return position ? { ...definition, position } : definition
              }),
            })
          }}
          onNodesChange={(changes) => {
            applyCanvasChanges(changes)
            const removed = new Set(
              changes.flatMap((change) =>
                change.type === 'remove' &&
                graph.nodes.find((node) => node.id === change.id)?.kind !== 'entry'
                  ? [change.id]
                  : [],
              ),
            )
            if (!readOnly && removed.size)
              onChange({
                ...graph,
                nodes: graph.nodes.filter((node) => !removed.has(node.id)),
                edges: graph.edges.filter(
                  (edge) => !removed.has(edge.source) && !removed.has(edge.target),
                ),
              })
          }}
          onEdgesChange={(changes) => {
            const removed = new Set(
              changes.filter((change) => change.type === 'remove').map((change) => change.id),
            )
            if (!readOnly && removed.size)
              onChange({ ...graph, edges: graph.edges.filter((edge) => !removed.has(edge.id)) })
          }}
          onConnect={(connection) => {
            const port = portSchema.safeParse(connection.sourceHandle)
            if (port.success && connection.source && connection.target)
              connect(connection.source, port.data, connection.target)
          }}
        >
          <Background variant={BackgroundVariant.Dots} gap={24} size={1} />
          <Controls
            showInteractive={false}
            position="bottom-left"
            className="!bottom-4 !left-4 !m-0 !overflow-hidden !rounded-xl !border !border-border !shadow-sm"
          />
        </ReactFlow>
      </section>
      {paletteDragging ? (
        <div className="pointer-events-none absolute inset-3 rounded-2xl border-2 border-dashed border-primary/40 bg-primary/5" />
      ) : null}
      <div className="pointer-events-none absolute inset-x-3 top-3 z-20 sm:inset-x-5 sm:top-5">
        <header className="pointer-events-auto flex flex-wrap items-center gap-2 rounded-2xl border bg-card p-2.5 shadow-sm sm:px-3.5">
          {toolbar}
          <div className="ml-auto flex flex-wrap items-center gap-1.5">
            <Button
              variant="ghost"
              size="sm"
              className="lg:hidden"
              onClick={() => {
                setShowPalette(!showPalette)
                setPanel(null)
              }}
            >
              <Layers />
              Blocks
            </Button>
            <Button
              aria-label="Step outline"
              title="Step outline"
              variant={panel === 'outline' ? 'secondary' : 'ghost'}
              size="sm"
              onClick={() => setPanel(panel === 'outline' ? null : 'outline')}
            >
              <List />
              <span className="hidden sm:inline">Outline</span>
            </Button>
            <Button
              aria-label="Workflow settings"
              title="Workflow settings"
              variant={panel === 'settings' ? 'secondary' : 'ghost'}
              size="sm"
              onClick={() => {
                setPanel(panel === 'settings' ? null : 'settings')
                setSelectedId(null)
                setShowPalette(false)
              }}
            >
              <Settings2 />
              <span className="hidden sm:inline">Settings</span>
            </Button>
            {actions}
          </div>
        </header>
      </div>
      <aside
        aria-label="Add a workflow step"
        className={`absolute bottom-20 left-3 top-36 z-10 w-48 flex-col overflow-hidden rounded-2xl border bg-card shadow-sm sm:left-5 sm:top-28 ${showPalette ? 'flex' : 'hidden lg:flex'}`}
      >
        <div className="flex items-center justify-between border-b px-4 py-3">
          <p className="text-[11px] font-semibold uppercase tracking-widest text-muted-foreground">
            Workflow blocks
          </p>
          <Button
            variant="ghost"
            size="icon-sm"
            className="lg:hidden"
            aria-label="Close block palette"
            onClick={() => setShowPalette(false)}
          >
            <X />
          </Button>
        </div>
        <p className="px-4 pb-2 pt-3 text-xs leading-relaxed text-muted-foreground">
          Drag onto the canvas, or click to add.
        </p>
        <div className="flex min-h-0 flex-col gap-1 overflow-auto px-2 pb-3">
          {NODE_CATALOG.filter((item) => item.kind !== 'entry').map((item) => (
            <Button
              key={item.kind}
              variant="ghost"
              disabled={readOnly}
              draggable={!readOnly}
              className="h-auto min-h-11 cursor-grab justify-start gap-2 whitespace-normal px-2.5 py-2 text-left text-xs active:cursor-grabbing"
              title={item.description}
              onDragStart={(event) => {
                event.dataTransfer.setData(DRAG_TYPE, item.kind)
                event.dataTransfer.effectAllowed = 'copy'
                setPaletteDragging(true)
              }}
              onDragEnd={() => setPaletteDragging(false)}
              onClick={() => addNode(item.kind)}
            >
              <GripVertical className="shrink-0 text-muted-foreground/50" />
              <span>{item.label}</span>
            </Button>
          ))}
        </div>
      </aside>
      {panel ? (
        <aside
          aria-label={
            panel === 'settings'
              ? 'Workflow settings'
              : panel === 'outline'
                ? 'Step outline'
                : panel === 'validation'
                  ? 'Workflow validation'
                  : 'Step configuration'
          }
          className="absolute bottom-5 right-3 top-36 z-10 flex w-[min(350px,calc(100%-24px))] flex-col overflow-hidden rounded-2xl border bg-card shadow-lg sm:right-5 sm:top-28"
        >
          <header className="flex items-center justify-between gap-2 border-b px-4 py-3">
            <h2 className="truncate text-sm font-semibold">
              {panel === 'settings'
                ? 'Workflow settings'
                : panel === 'outline'
                  ? 'Step outline'
                  : panel === 'validation'
                    ? 'Before publishing'
                    : selected?.label || 'Step settings'}
            </h2>
            <div className="flex shrink-0 gap-1">
              {panel === 'step' && selected && selected.kind !== 'entry' ? (
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label="Delete selected step"
                  disabled={readOnly}
                  onClick={() => removeNode(selected.id)}
                >
                  <Trash2 />
                </Button>
              ) : null}
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="Close settings card"
                onClick={closePanel}
              >
                <X />
              </Button>
            </div>
          </header>
          <div className="min-h-0 flex-1 overflow-auto overscroll-contain p-4">
            {panel === 'settings' ? (
              <fieldset disabled={readOnly} className="min-w-0 border-0 p-0">
                <WorkflowSettings graph={graph} onChange={onChange} options={options} />
              </fieldset>
            ) : panel === 'outline' ? (
              <ol className="flex flex-col gap-3">
                {graph.nodes.map((node, index) => (
                  <li key={node.id} className="rounded-xl border bg-background p-3">
                    <Button
                      variant="ghost"
                      className="mb-3 h-auto justify-start whitespace-normal px-0 text-left text-xs"
                      onClick={() => chooseNode(node.id)}
                    >
                      {index + 1}. {node.label || node.kind}
                    </Button>
                    <OutputConnections
                      graph={graph}
                      node={node}
                      readOnly={readOnly}
                      onConnect={connect}
                    />
                  </li>
                ))}
              </ol>
            ) : panel === 'validation' ? (
              <ul className="flex flex-col gap-3 text-sm text-muted-foreground">
                {errors.map((error, index) => (
                  <li key={index} className="flex items-start gap-2">
                    <CircleAlert className="mt-0.5 size-4 shrink-0" />
                    {error}
                  </li>
                ))}
              </ul>
            ) : selected ? (
              <div className="flex flex-col gap-5">
                <fieldset disabled={readOnly} className="min-w-0 border-0 p-0">
                  <NodeEditor
                    key={selected.id}
                    node={selected}
                    options={options}
                    onChange={updateNode}
                  />
                </fieldset>
                {nodePorts(selected).length > 0 ? (
                  <div className="flex flex-col gap-3 border-t pt-4">
                    <p className="flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                      <ArrowDown className="size-3" />
                      Connect outputs
                    </p>
                    <OutputConnections
                      graph={graph}
                      node={selected}
                      readOnly={readOnly}
                      onConnect={connect}
                    />
                  </div>
                ) : null}
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">Select a step to configure it.</p>
            )}
          </div>
        </aside>
      ) : null}
      <div className="pointer-events-none absolute bottom-5 left-16 right-4 z-10 flex justify-center">
        <Button
          variant="outline"
          size="sm"
          className="pointer-events-auto max-w-full rounded-full bg-card px-3 shadow-sm"
          onClick={() =>
            errors.length
              ? setPanel(panel === 'validation' ? null : 'validation')
              : setPanel('settings')
          }
        >
          {errors.length ? (
            <CircleAlert className="text-muted-foreground" />
          ) : (
            <Check className="text-primary" />
          )}
          <span className="truncate">
            {errors.length
              ? `${errors.length} ${errors.length === 1 ? 'item' : 'items'} to finish before publishing`
              : `${graph.nodes.length} steps · Ready to preview`}
          </span>
        </Button>
      </div>
    </div>
  )
}
