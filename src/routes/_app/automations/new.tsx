import { useState } from 'react'
import { createFileRoute } from '@tanstack/react-router'
import { AutomationEditor } from '@/components/automations/automation-editor'
import { createBlankGraph } from '@/lib/automations/catalog'

export const Route = createFileRoute('/_app/automations/new')({ component: NewAutomationPage })

function NewAutomationPage() {
  const [graph] = useState(createBlankGraph)
  return <AutomationEditor initial={{ name: '', graph, status: 'draft' }} />
}
