'use client'

import { createContext, useContext, useEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react'

import {
  ProjectOverflowIcon,
  ProjectTabIcon,
} from '@/components/project/ProjectTabIcon'
import { parseShopItem } from '@/lib/shop-item-link'
import { track } from '@/lib/analytics'
import { requestProjectTabNavigation } from '@/providers/ProjectRouteContext'
import { peekProjectHandleFromRoute, projectRouteSegmentFromPathname } from '@/lib/project-handle-route'

export type TabDef = {
  /** Exact label shown on the tab button. */
  label: string
  /** Renders the tab's content. Tabs are lazy: first activation mounts it,
   *  after which it stays mounted (hidden) so reads don't re-fire. */
  content: ReactNode
}

const TabShowing = createContext(true)

/**
 * Whether the tab panel this component sits in is the one showing. A visited
 * tab stays mounted while hidden. True outside any tab.
 */
function useTabShowing(): boolean {
  return useContext(TabShowing)
}

/**
 * Options for a polling query inside a tab: silent while its tab is hidden,
 * and read again each time the tab comes back, since the answer it kept may
 * be a whole refresh old by then.
 */
export function useTabPolling(): { subscribed: boolean; refetchOnMount: true | 'always' } {
  const showing = useTabShowing()
  const wasHidden = useRef(false)
  if (!showing) wasHidden.current = true
  return { subscribed: showing, refetchOnMount: wasHidden.current ? 'always' : true }
}

/** One tab's panel: hidden rather than unmounted, and showing only when its parent tab is. */
function TabPanel({
  selected,
  covered = false,
  children,
}: {
  selected: boolean
  /** Something else is shown in place of the whole tab area. */
  covered?: boolean
  children: ReactNode
}) {
  const parentShowing = useTabShowing()
  return (
    <div hidden={!selected}>
      <TabShowing.Provider value={selected && !covered && parentShowing}>{children}</TabShowing.Provider>
    </div>
  )
}

const PROJECT_OVERFLOW_TABS = new Set(['extras', 'operator', 'owner'])

/** URL-hash slug for a tab label (website/ parity: tabSlug). */
export function tabSlug(label: string): string {
  return label.toLowerCase().replace(/[^a-z0-9]/g, '')
}

/**
 * Next patches the history instance and can treat a hash-only update as an
 * app-router restore while its private history marker is unavailable during
 * hydration. Use the browser's native prototype method: tabs are local UI
 * state, so changing their shareable hash must never reload the project route.
 */
export function replaceTabHash(hash: string): void {
  const history = window.history
  const nativeReplaceState = Object.getPrototypeOf(history)?.replaceState as
    | History['replaceState']
    | undefined

  if (nativeReplaceState) {
    nativeReplaceState.call(history, history.state, '', hash)
    return
  }

  // Minimal non-browser test doubles may not model History.prototype.
  history.replaceState(history.state, '', hash)
}

/** A tab the visitor chose gets its own history entry, for the same native-method reason. */
function pushTabHash(hash: string): void {
  if (window.location.hash === hash) return
  const history = window.history
  const nativePushState = Object.getPrototypeOf(history)?.pushState as History['pushState'] | undefined
  if (nativePushState) nativePushState.call(history, history.state, '', hash)
  else history.pushState(history.state, '', hash)
}

/** Keep local tab state and shareable hashes under the verified alias lease. */
function commitProjectTabHash(write: () => void): void {
  const commit = () => {
    write()
    window.dispatchEvent(new Event('hashchange'))
  }
  const segment = projectRouteSegmentFromPathname(window.location.pathname)
  // A handle whose normalizer is still loading (undefined) goes through
  // verification too; the provider waits for it.
  if (segment && peekProjectHandleFromRoute(segment) !== null) requestProjectTabNavigation(commit)
  else commit()
}

export function replaceProjectTabHash(hash: string): void {
  commitProjectTabHash(() => replaceTabHash(hash))
}

export function pushProjectTabHash(hash: string): void {
  commitProjectTabHash(() => pushTabHash(hash))
}

/** The path of the project page these tabs are on, as shop item links spell it. */
const ProjectItemPath = createContext<string | undefined>(undefined)

/**
 * A click handler for a shop item link that opens the item over wherever the
 * visitor is, without changing tab. A link to another page, such as another
 * chain's deployment or from a feed elsewhere, navigates as usual.
 */
export function useOpenShopItemHere(): (event: MouseEvent<HTMLAnchorElement>) => void {
  const path = useContext(ProjectItemPath)
  return event => {
    if (new URL(event.currentTarget.href).pathname === path) openShopItemHere(event)
  }
}

/** For the shop's own links, which are always on its page. */
export function openShopItemHere(event: MouseEvent<HTMLAnchorElement>) {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
  event.preventDefault()
  const params = new URLSearchParams(window.location.search)
  new URL(event.currentTarget.href).searchParams.forEach((value, key) => params.set(key, value))
  pushProjectTabHash(`?${params}${window.location.hash}`)
}

/** Where the reserved split editor lives. The last segment asks it to open. */
export const editReservedSplitsHash = (isRevnet: boolean) =>
  isRevnet ? '#owners/splits/edit' : '#rulesets/edit-reserved'

/** Opens the shop's add-item dialog for community items. */
export const addCommunityItemHash = '#shop/add-item'

/** Run `action` when the URL reaches `hash`: on mount, since tabs mount lazily, and on later changes. */
export function useTabHashAction(hash: string | undefined, action: () => void): void {
  useEffect(() => {
    if (!hash) return
    const apply = () => {
      if (window.location.hash === hash) action()
    }
    apply()
    window.addEventListener('hashchange', apply)
    return () => window.removeEventListener('hashchange', apply)
  }, [hash, action])
}

/**
 * The shared tab machinery every variant renders (SubTabs here, AccountTabs
 * on the account view): the tablist row and the lazily-mounted panels. A
 * tab's content mounts on first activation and then stays mounted (hidden)
 * so its reads don't re-fire; each variant passes its own spacing classes.
 */
export function TabShell({
  tabs,
  active,
  onSelect,
  listClassName,
  buttonClassName,
  panelClassName,
  ariaLabel,
}: {
  tabs: TabDef[]
  active: number
  onSelect: (index: number) => void
  listClassName: string
  buttonClassName: string
  panelClassName: string
  ariaLabel?: string
}) {
  // Every index that has ever been active stays mounted. Adding during
  // render is safe: it's idempotent and only ever grows the set.
  const mounted = useRef(new Set<number>())
  mounted.current.add(active)

  return (
    <div>
      <div
        role="tablist"
        aria-label={ariaLabel}
        className={`touch-pan-x overflow-y-hidden overscroll-x-contain ${listClassName}`}
      >
        {tabs.map((tab, i) => (
          <button
            key={tab.label}
            type="button"
            role="tab"
            aria-selected={active === i}
            onClick={() => onSelect(i)}
            className={`${buttonClassName} ${
              active === i
                ? 'border-ink text-ink'
                : 'border-transparent text-smoke-500 hover:text-ink'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>
      <div className={panelClassName}>
        {tabs.map((tab, i) =>
          mounted.current.has(i) ? (
            <TabPanel key={tab.label} selected={active === i}>
              {tab.content}
            </TabPanel>
          ) : null,
        )}
      </div>
    </div>
  )
}

/**
 * The project page's tab row + content area (website/ parity). Deep links
 * via the URL hash (#tab or #tab/subtab); lazy-mounts each tab on first
 * view and keeps it mounted after, like website/'s built{} cache.
 */
export function ProjectTabs({
  tabs,
  sidebar,
  activity,
  itemPath,
}: {
  tabs: TabDef[]
  sidebar: ReactNode
  activity: ReactNode
  /** This project's path in shop item links: those open over the page. */
  itemPath?: string
}) {
  const firstSlug = tabSlug(tabs[0]?.label ?? '')
  // Phones show the feed as its own Latest tab, at #latest. Older #activity links still open it.
  const activitySlug = 'latest'
  const [activeSlug, setActiveSlug] = useState(firstSlug)
  const [isSingleColumn, setIsSingleColumn] = useState(false)
  const [overflowExpanded, setOverflowExpanded] = useState(false)
  // The shop draws a linked item over whichever tab is showing, so it is mounted for one.
  const [itemLinked, setItemLinked] = useState(false)
  const subtabByParent = useRef<Record<string, string>>({})
  const mounted = useRef(new Set<string>())
  const tabRow = useRef<HTMLDivElement>(null)
  const tapped = useRef(false)

  const normalActiveSlug = tabs.some(
    tab => tabSlug(tab.label) === activeSlug,
  )
    ? activeSlug
    : firstSlug
  const activityActive = isSingleColumn && activeSlug === activitySlug
  const visibleTabs = tabs.filter(
    tab => !PROJECT_OVERFLOW_TABS.has(tabSlug(tab.label)),
  )
  const overflowTabs = tabs.filter(tab =>
    PROJECT_OVERFLOW_TABS.has(tabSlug(tab.label)),
  )
  mounted.current.add(normalActiveSlug)
  if (itemLinked) mounted.current.add('shop')
  // A change of tab, not the one the page opened on (that is the Project View).
  const shownTab = useRef<string | null>(null)
  useEffect(() => {
    if (shownTab.current !== null && shownTab.current !== normalActiveSlug) track('Project Tab', { tab: normalActiveSlug })
    shownTab.current = normalActiveSlug
  }, [normalActiveSlug])

  // Resolve the initial tab from the URL hash, and follow hash changes
  // (back/forward navigation). Activity participates whenever the project
  // shell is single-column.
  useEffect(() => {
    const singleColumnQuery = window.matchMedia('(max-width: 800px)')
    // An item link without a tab lands on the shop. Only on arrival: an item opened later stays over its tab.
    if (!window.location.hash && parseShopItem(new URLSearchParams(window.location.search))) replaceTabHash('#shop')
    const apply = () => {
      setItemLinked(!!parseShopItem(new URLSearchParams(window.location.search)))
      const fragment = window.location.hash.slice(1)
      const [slug, child] = fragment.split('/')
      const singleColumn = singleColumnQuery.matches
      setIsSingleColumn(singleColumn)

      if (slug) {
        const normalized = tabSlug(slug)
        if (child) subtabByParent.current[normalized] = tabSlug(child)
        else delete subtabByParent.current[normalized]

        if (singleColumn && (normalized === activitySlug || normalized === 'activity')) {
          setActiveSlug(activitySlug)
          return
        }
        const tab = tabs.find(t => tabSlug(t.label) === normalized)
        if (tab) {
          setActiveSlug(tabSlug(tab.label))
          return
        }
      }

      setActiveSlug(firstSlug)
    }
    apply()
    window.addEventListener('hashchange', apply)
    singleColumnQuery.addEventListener('change', apply)
    return () => {
      window.removeEventListener('hashchange', apply)
      singleColumnQuery.removeEventListener('change', apply)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Keep the active tab in view: a linked tab can sit past the row's edge on a phone.
  useEffect(() => {
    const row = tabRow.current
    if (!row) return
    const box = row.querySelector('[aria-selected="true"]')?.getBoundingClientRect()
    const rowBox = row.getBoundingClientRect()
    if (box && (box.left < rowBox.left || box.right > rowBox.right)) {
      // Only the row moves: scrollIntoView would also scroll the page to the tabs.
      row.scrollLeft += box.left + box.width / 2 - (rowBox.left + rowBox.width / 2)
    }
    // On a phone the row can sit at the fold, with the tapped tab's content below it.
    if (tapped.current && isSingleColumn) row.scrollIntoView({ block: 'start', behavior: 'instant' })
    tapped.current = false
  }, [activeSlug, isSingleColumn])

  const activate = (nextSlug: string) => {
    tapped.current = true
    const [currentParent, currentChild] = window.location.hash
      .replace('#', '')
      .split('/')
    if (currentParent && currentChild) {
      subtabByParent.current[tabSlug(currentParent)] = tabSlug(currentChild)
    }

    const child = subtabByParent.current[nextSlug]
    pushProjectTabHash(`#${nextSlug}${child ? `/${child}` : ''}`)
  }

  const buttonClasses = (selected: boolean) =>
    `inline-flex min-h-[44px] shrink-0 items-center gap-2 whitespace-nowrap border-b-2 px-3.5 font-agrandir text-sm font-medium transition-colors ${
      selected
        ? 'border-ink text-ink'
        : 'border-transparent text-smoke-500 hover:text-ink'
    }`

  return (
    <ProjectItemPath.Provider value={itemPath}>
    <div className="mt-10 flex flex-col min-[801px]:flex-row min-[801px]:gap-10">
      <aside className="contents min-[801px]:order-1 min-[801px]:flex min-[801px]:w-[320px] min-[801px]:shrink-0 min-[801px]:flex-col lg:w-[384px]">
        <div className="order-1 min-[801px]:order-none">{sidebar}</div>
        <div
          className={`order-3 ${
            activityActive ? 'block' : 'hidden'
          } pt-6 min-[801px]:order-none min-[801px]:flex grow min-[801px]:flex-col min-[801px]:pt-0`}
        >
          {activity}
        </div>
      </aside>

      <div className="contents min-[801px]:order-2 min-[801px]:block min-[801px]:min-w-0 min-[801px]:flex-1">
        <div className="order-2 -mx-1 mt-8 flex border-b border-smoke-200 px-1 min-[801px]:order-none min-[801px]:mt-0">
          <div
            ref={tabRow}
            data-project-tab-scroll
            className="scrollbar-none flex min-w-0 flex-1 scroll-mt-28 touch-pan-x gap-1 overflow-x-auto overflow-y-hidden overscroll-x-contain"
          >
            <div
              role="tablist"
              aria-label="Project sections"
              className="flex shrink-0 gap-1"
            >
              <button
                type="button"
                role="tab"
                aria-selected={activityActive}
                onClick={() => activate(activitySlug)}
                className={`${buttonClasses(activityActive)} min-[801px]:hidden`}
              >
                <ProjectTabIcon label="Activity" />
                Latest
              </button>
              {[...visibleTabs, ...(overflowExpanded ? overflowTabs : [])].map(tab => {
                const slug = tabSlug(tab.label)
                const selected = !activityActive && normalActiveSlug === slug
                return (
                  <button
                    key={tab.label}
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    onClick={() => activate(slug)}
                    className={buttonClasses(selected)}
                  >
                    <ProjectTabIcon label={tab.label} />
                    <span>{tab.label}</span>
                  </button>
                )
              })}
            </div>
            <ProjectOverflowMenu
              tabs={overflowTabs}
              activeSlug={activityActive ? activitySlug : normalActiveSlug}
              expanded={overflowExpanded}
              onToggle={() => setOverflowExpanded(current => !current)}
            />
          </div>
        </div>

        <div
          className={`order-4 pt-6 min-[801px]:order-none ${
            activityActive ? 'hidden' : 'block'
          }`}
        >
          {tabs.map(tab => {
            const slug = tabSlug(tab.label)
            return mounted.current.has(slug) ? (
              <TabPanel key={tab.label} selected={normalActiveSlug === slug} covered={activityActive}>
                {tab.content}
              </TabPanel>
            ) : null
          })}
        </div>
      </div>
    </div>
    </ProjectItemPath.Provider>
  )
}

function ProjectOverflowMenu({
  tabs,
  activeSlug,
  expanded,
  onToggle,
}: {
  tabs: TabDef[]
  activeSlug: string
  expanded: boolean
  onToggle: () => void
}) {
  const activeTab = tabs.find(tab => tabSlug(tab.label) === activeSlug)

  if (!tabs.length) return null

  return (
    <button
      type="button"
      aria-label={`More project sections${activeTab ? `, current: ${activeTab.label}` : ''}`}
      aria-expanded={expanded}
      onClick={onToggle}
      className={`flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center border-b-2 px-3 text-xl leading-none transition-colors ${
        activeTab && !expanded
          ? 'border-ink text-ink'
          : 'border-transparent text-smoke-500 hover:text-ink'
      }`}
    >
      <span
        data-overflow-orientation={expanded ? 'horizontal' : 'vertical'}
        className={`transition-transform ${expanded ? 'rotate-90' : ''}`}
      >
        <ProjectOverflowIcon />
      </span>
    </button>
  )
}

/**
 * A subtab row used inside project tabs. When `hashParent` is provided, the
 * second URL-hash segment selects and deep-links the subtab (`#shop/customers`).
 */
export function SubTabs({
  tabs,
  hashParent,
}: {
  tabs: TabDef[]
  hashParent?: string
}) {
  const [active, setActive] = useState(0)

  useEffect(() => {
    if (!hashParent) return
    const apply = () => {
      const [parent, child] = window.location.hash.replace('#', '').split('/')
      if (tabSlug(parent ?? '') !== tabSlug(hashParent)) return
      const i = child
        ? tabs.findIndex(tab => tabSlug(tab.label) === tabSlug(child))
        : 0
      if (i < 0) return
      setActive(i)
    }
    apply()
    window.addEventListener('hashchange', apply)
    return () => window.removeEventListener('hashchange', apply)
    // The tab definitions are stable for the mounted section; only their
    // labels are used here, and remounting re-runs this resolver.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hashParent])

  const activate = (i: number) => {
    if (hashParent) {
      pushProjectTabHash(
        `#${tabSlug(hashParent)}/${tabSlug(tabs[i].label)}`,
      )
    } else setActive(i)
  }

  return (
    <TabShell
      tabs={tabs}
      active={active}
      onSelect={activate}
      listClassName="scrollbar-none flex gap-6 overflow-x-auto border-b border-smoke-200"
      buttonClassName="min-h-[40px] shrink-0 whitespace-nowrap border-b-2 px-1 font-agrandir text-sm font-medium transition-colors"
      panelClassName="pt-4"
    />
  )
}
