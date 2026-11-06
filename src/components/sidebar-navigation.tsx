import { Link } from '@tanstack/react-router'
import { ChevronRight } from 'lucide-react'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubItem,
  SidebarMenuSubButton,
  useSidebar,
} from '@/components/ui/sidebar'
import { allowedNavGroups, isNavPathActive } from '@/lib/navigation'
import type { NavGroup } from '@/lib/navigation'
import type { Permission } from '@/lib/permission-catalog'

export function SidebarNavigation({
  permissions,
  pathname,
  onNavigate,
}: {
  permissions: readonly Permission[]
  pathname: string
  onNavigate: () => void
}) {
  const { state, isMobile } = useSidebar()
  const collapsed = state === 'collapsed' && !isMobile
  return (
    <SidebarGroup>
      <SidebarGroupLabel>Workspace</SidebarGroupLabel>
      <SidebarGroupContent>
        <SidebarMenu aria-label="Main navigation">
          {allowedNavGroups(permissions).map((group) => (
            <NavigationCategory
              key={group.id}
              group={group}
              pathname={pathname}
              collapsed={collapsed}
              onNavigate={onNavigate}
            />
          ))}
        </SidebarMenu>
      </SidebarGroupContent>
    </SidebarGroup>
  )
}
function NavigationCategory({
  group,
  pathname,
  collapsed,
  onNavigate,
}: {
  group: NavGroup
  pathname: string
  collapsed: boolean
  onNavigate: () => void
}) {
  const active = group.items.some((item) => isNavPathActive(item.to, pathname))
  if (collapsed)
    return (
      <SidebarMenuItem>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <SidebarMenuButton tooltip={group.label} aria-label={group.label} isActive={active}>
              <group.icon />
              <span>{group.label}</span>
            </SidebarMenuButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent side="right" align="start" sideOffset={10} className="min-w-56">
            <DropdownMenuLabel>{group.label}</DropdownMenuLabel>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              {group.items.map((item) => (
                <DropdownMenuItem key={item.to} asChild>
                  <Link
                    to={item.to}
                    onClick={onNavigate}
                    aria-current={isNavPathActive(item.to, pathname) ? 'page' : undefined}
                  >
                    <item.icon />
                    <span>{item.label}</span>
                  </Link>
                </DropdownMenuItem>
              ))}
            </DropdownMenuGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      </SidebarMenuItem>
    )
  return (
    <Collapsible
      key={active ? 'current' : 'other'}
      asChild
      defaultOpen={active}
      className="group/nav-category"
    >
      <SidebarMenuItem>
        <CollapsibleTrigger asChild>
          <SidebarMenuButton aria-label={group.label} isActive={active} className="h-11 md:h-9">
            <group.icon />
            <span>{group.label}</span>
            <ChevronRight className="ml-auto transition-transform duration-150 group-data-[state=open]/nav-category:rotate-90" />
          </SidebarMenuButton>
        </CollapsibleTrigger>
        <CollapsibleContent>
          <SidebarMenuSub>
            {group.items.map((item) => (
              <SidebarMenuSubItem key={item.to}>
                <SidebarMenuSubButton
                  asChild
                  isActive={isNavPathActive(item.to, pathname)}
                  className="h-11 md:h-9"
                >
                  <Link
                    to={item.to}
                    onClick={onNavigate}
                    aria-current={isNavPathActive(item.to, pathname) ? 'page' : undefined}
                  >
                    <item.icon />
                    <span>{item.label}</span>
                  </Link>
                </SidebarMenuSubButton>
              </SidebarMenuSubItem>
            ))}
          </SidebarMenuSub>
        </CollapsibleContent>
      </SidebarMenuItem>
    </Collapsible>
  )
}
