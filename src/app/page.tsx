import Image from 'next/image'
import Link from 'next/link'
import { Suspense, type ReactNode } from 'react'
import accountsIllustration from '@/assets/illustrations/accounts.png'
import autoIssuanceIllustration from '@/assets/illustrations/auto-issuance.png'
import extrasIllustration from '@/assets/illustrations/extras.png'
import fruitApple from '@/assets/illustrations/fruit-apple.png'
import fruitBanana from '@/assets/illustrations/fruit-banana.png'
import fruitBananas from '@/assets/illustrations/fruit-bananas.png'
import fruitCherries from '@/assets/illustrations/fruit-cherries.png'
import fruitDragon from '@/assets/illustrations/fruit-dragon.png'
import fruitLemon from '@/assets/illustrations/fruit-lemon.png'
import fruitStrawberry from '@/assets/illustrations/fruit-strawberry.png'
import fruitWatermelon from '@/assets/illustrations/fruit-watermelon.png'
import juiceboxHero from '@/assets/illustrations/juicebox-hero.png'
import juiceboxLogo from '@/assets/brand/logo-icon.svg'
import assangeDaoLogo from '@/assets/trusted/assangedao.png'
import constitutionDaoLogo from '@/assets/trusted/constitutiondao.jpg'
import cryoDaoLogo from '@/assets/trusted/cryodao.jpg'
import sharkDaoLogo from '@/assets/trusted/sharkdao.png'
import tornadoDefenseLogo from '@/assets/trusted/tornado-defense.png'
import loansIllustration from '@/assets/illustrations/loans.png'
import marketIllustration from '@/assets/illustrations/market.png'
import operatorIllustration from '@/assets/illustrations/operator.png'
import settlementIllustration from '@/assets/illustrations/settlement.png'
import shopIllustration from '@/assets/illustrations/shop.png'
import splitsIllustration from '@/assets/illustrations/splits.png'
import termsIllustration from '@/assets/illustrations/terms.png'
import { getTrendingCards, TrendingCard } from '@/lib/trending'
import { freshRows, readActivityRows } from '@/lib/activity-rows'
import { getRecentActivity } from '@/lib/bendystraw'
import { readIndexedMetadataJson } from '@/lib/metadata-json.server'
import { getTopBalanceProjects, type TopBalanceProject } from '@/lib/top-projects'
import { ChainIcon } from '@/components/ChainIcon'
import { HomeAuditPromptLink as AuditPromptLink } from './page-client'
import { ActivityRows } from '@/components/LoadingSkeletons'
import { Skeleton } from '@/components/ui/Skeleton'
import { FreshActivity } from '@/components/FreshActivity'
import { HomepageDiscoveryLayout } from '@/components/HomepageDiscoveryLayout'
import { ProjectLogo } from '@/components/ProjectLogo'
import { ProjectLink } from '@/components/ProjectLink'
import { ProjectRowName, repeatedNames } from '@/components/ProjectRowName'
import { PowerYourPlatform } from '@/components/PowerYourPlatform'
import { TopProjectRows } from '@/components/TopProjectRows'
import { SecuredReserves } from '@/components/SecuredReserves'
import { formatUsd18, timeAgo } from '@/lib/format'
import { getNewProjects, type NewProject } from '@/lib/new-projects'
import { getHomepageReserves } from '@/lib/homepage-reserves'
import { JUICEBOX_ONE_LINER } from '@/lib/one-liner'

export const revalidate = 120

const ONE_LINER_BREAK = JUICEBOX_ONE_LINER.indexOf('transparently')
const ONE_LINER_LEAD = JUICEBOX_ONE_LINER.slice(0, ONE_LINER_BREAK).trimEnd()
const ONE_LINER_REST = JUICEBOX_ONE_LINER.slice(ONE_LINER_BREAK)

const FRUIT_SEPARATOR = [
  { src: fruitCherries, className: '-rotate-6' },
  { src: fruitDragon, className: 'translate-y-2 rotate-6' },
  { src: fruitLemon, className: '-translate-y-1 -rotate-3' },
  { src: fruitBanana, className: 'translate-y-2 rotate-6' },
  { src: fruitStrawberry, className: '-translate-y-2 rotate-3' },
  { src: fruitBananas, className: '-rotate-6' },
  { src: fruitWatermelon, className: 'translate-y-1 rotate-6' },
  { src: fruitApple, className: '-translate-y-1 -rotate-3' },
]

const TRUSTED_BY = [
  {
    name: 'Tornado Cash legal defense',
    logo: tornadoDefenseLogo,
    description: 'Raised funds for the legal defense of the Tornado Cash developers.',
  },
  {
    name: 'ConstitutionDAO',
    logo: constitutionDaoLogo,
    description: 'Thousands of people pooled money in a week to bid on a first printing of the US Constitution.',
  },
  {
    name: 'AssangeDAO',
    logo: assangeDaoLogo,
    description: "Raised money to support Julian Assange's legal defense.",
  },
  {
    name: 'CryoDAO',
    logo: cryoDaoLogo,
    description: 'Funds cryopreservation and longevity research, decided by its community.',
  },
  {
    name: 'SharkDAO',
    logo: sharkDaoLogo,
    description: 'A community that pools money to collect art and back the projects its members choose.',
  },
  {
    name: 'Juicebox itself',
    logo: juiceboxLogo,
    description: "Juicebox's own business runs on the protocol, with its money rules public like any other project.",
  },
] as const

const WHY_JUICEBOX_POINTS = [
  'Accept payments from around the world.',
  'Incentivize supporters, customers, and contributors.',
  'Set money rules that anyone can check.',
  'Start with flexible terms and lock in important bits over time.',
  'Share payouts and cash outs with anyone.',
  'Build custom experiences with open-source tools.',
  'Follow payments, payouts, and changes to the rules in the public record.',
  'Automate and delegate to AIs, as needed.',
]

const JUICEBOX_FEATURES = [
  {
    title: 'Rules you can trust',
    description:
      'Choose which terms can change and which stay fixed. Evolve guardrails over time.',
    illustration: termsIllustration,
    art: 'tall',
    wide: true,
  },
  {
    title: 'A Shop built into your project',
    description:
      'Sell things through your project’s shop.',
    illustration: shopIllustration,
    art: 'square',
  },
  {
    title: 'Share with a team or community',
    description:
      'Send payouts and incentives to contributors, partners, customers, and other supporters.',
    illustration: splitsIllustration,
    art: 'wide',
  },
  {
    title: 'Clear terms for everyone',
    description:
      'Agreements are enforced, keeping everyone accountable.',
    illustration: marketIllustration,
    imageMaxWidth: 'max-w-[520px]',
    art: 'tall',
    wide: true,
    reverse: true,
  },
  {
    title: 'One community, everywhere',
    description:
      'Use your project token across Ethereum, Base, Arbitrum, Optimism, and more as new legit networks emerge.',
    illustration: accountsIllustration,
    art: 'tall',
  },
  {
    title: 'Scale effortlessly',
    description:
      'Easy enough for a group of friends, powerful enough for a global network of anons and agents.',
    illustration: extrasIllustration,
    art: 'wide',
  },
  {
    title: 'Fuel your victory',
    description:
      'Automate payouts and incentives so you can focus on the road ahead.',
    illustration: autoIssuanceIllustration,
    art: 'wide',
    wide: true,
  },
  {
    title: 'Borrow against tokens',
    description:
      'On some projects, holders can borrow funds and recover their tokens by repaying before the deadline.',
    illustration: loansIllustration,
    art: 'tall',
  },
  {
    title: 'Move between chains',
    description:
      'Let holders move tokens and their backing funds between supported networks.',
    illustration: settlementIllustration,
    art: 'wide',
  },
  {
    title: 'Control on your terms',
    description:
      'Manage the project yourself, give others specific permissions, or make sure the rules stay fixed forever.',
    illustration: operatorIllustration,
    art: 'tall',
    wide: true,
    reverse: true,
  },
]

const HOMEPAGE_DATA_TIMEOUT_MS = 9_000

function withTimeout<T>(promise: Promise<T>, milliseconds: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timeout = setTimeout(
      () => reject(new Error('Homepage data request timed out')),
      milliseconds,
    )
    promise.then(
      value => {
        clearTimeout(timeout)
        resolve(value)
      },
      error => {
        clearTimeout(timeout)
        reject(error)
      },
    )
  })
}

function FruitSeparator() {
  return (
    <div className="mt-16 py-6 sm:mt-20 sm:py-8" aria-hidden>
      <div className="grid grid-cols-4 items-center gap-x-3 gap-y-4 sm:grid-cols-8 sm:gap-x-5">
        {FRUIT_SEPARATOR.map(({ src, className }) => (
          <div key={src.src} className={`flex h-20 items-center justify-center sm:h-28 ${className}`}>
            <Image
              src={src}
              alt=""
              sizes="(min-width: 640px) 128px, 80px"
              className="h-full w-full object-contain"
            />
          </div>
        ))}
      </div>
    </div>
  )
}

/**
 * The fold paints at once — hero, headings, panel frames — and each panel
 * streams in behind its own Suspense boundary with a ghost of its rows, so a
 * slow feed never blanks the page or holds the others back.
 */
function HomepageDiscovery() {
  return (
    <section
      id="trending"
      className="mx-auto max-w-[1800px] px-4 pb-0 pt-3 sm:px-6 sm:pt-12"
    >
      <HomepageDiscoveryLayout
        hero={<HeroColumn />}
        summary={
          <Suspense fallback={<ReservesSkeleton />}>
            <ReservesPanel />
          </Suspense>
        }
        activity={
          <DashboardColumn
            title="Latest"
            headingClassName="hidden sm:flex"
            panelClassName="xl:h-auto xl:min-h-0 xl:flex-1"
          >
            {/* Ghost rows must outrun the card, which fills the column on wide screens. */}
            <Suspense fallback={<ActivityRows rows={14} />}>
              <ActivityPanel />
            </Suspense>
          </DashboardColumn>
        }
        trending={
          <DashboardColumn
            title="Trending"
            headingClassName="hidden xl:flex"
          >
            <Suspense fallback={<ProjectRowsSkeleton rows={8} />}>
              <TrendingPanel />
            </Suspense>
          </DashboardColumn>
        }
        top={
          <DashboardColumn
            title="Top"
            headingClassName="hidden xl:flex"
            panelClassName="xl:h-auto xl:min-h-0 xl:flex-1"
          >
            <Suspense fallback={<ProjectRowsSkeleton rows={8} />}>
              <TopPanel />
            </Suspense>
          </DashboardColumn>
        }
        newProjects={
          <DashboardColumn
            title="New"
            headingClassName="hidden xl:flex"
            panelClassName="xl:h-auto xl:min-h-0 xl:flex-1"
          >
            <Suspense fallback={<ProjectRowsSkeleton rows={8} />}>
              <NewPanel />
            </Suspense>
          </DashboardColumn>
        }
      />
    </section>
  )
}

/** Data hiccups degrade to an empty region; the panel always renders. */
async function settled<T>(promise: Promise<T>, fallback: T): Promise<T> {
  try {
    return await withTimeout(promise, HOMEPAGE_DATA_TIMEOUT_MS)
  } catch {
    return fallback
  }
}

async function ReservesPanel() {
  const reserves = await settled(getHomepageReserves(), null)
  return reserves ? <SecuredReserves data={reserves} /> : null
}

async function ActivityPanel() {
  const activity = await settled(
    readActivityRows((limit, offset) => getRecentActivity(limit, offset, readIndexedMetadataJson), 8, 0, events => freshRows(events).length),
    { events: [], hasMore: false },
  )
  return <FreshActivity initialEvents={activity.events} initialHasMore={activity.hasMore} />
}

async function TrendingPanel() {
  const cards = await settled<TrendingCard[]>(getTrendingCards(8), [])
  return <ProjectRows cards={cards} />
}

async function TopPanel() {
  const top = await settled<TopBalanceProject[]>(getTopBalanceProjects(9), [])
  return (
    <TopProjectRows initialProjects={top.slice(0, 8)} initialHasMore={top.length > 8} />
  )
}

async function NewPanel() {
  const projects = await settled<NewProject[]>(getNewProjects(8), [])
  return <NewProjectRows projects={projects} />
}

function ReservesSkeleton() {
  return (
    <div role="status" aria-label="Loading reserves" className="space-y-3">
      <span className="sr-only">Loading reserves</span>
      <Skeleton className="h-10 w-48 rounded" />
      <Skeleton className="h-3 w-32 rounded" />
    </div>
  )
}

/** Ghost rows matching the project rows' geometry, so the fill is in place. */
function ProjectRowsSkeleton({ rows }: { rows: number }) {
  return (
    <ol className="divide-y divide-smoke-100" role="status" aria-label="Loading projects">
      <span className="sr-only">Loading projects</span>
      {Array.from({ length: rows }, (_, index) => (
        <li key={index} className="flex h-28 items-center gap-3 px-4 py-3" aria-hidden="true">
          <Skeleton className="h-3 w-3 rounded" />
          <Skeleton className="h-10 w-10 shrink-0 rounded-lg" />
          <div className="min-w-0 flex-1 space-y-2">
            <Skeleton className={`h-3 rounded ${index % 2 === 0 ? 'w-36' : 'w-28'}`} />
            <Skeleton className="h-2.5 w-24 rounded" />
            <Skeleton className="h-2.5 w-32 rounded" />
          </div>
        </li>
      ))}
    </ol>
  )
}

function DashboardColumn({
  title,
  children,
  headingClassName,
  panelClassName = '',
}: {
  title: string
  children: ReactNode
  headingClassName: string
  panelClassName?: string
}) {
  return (
    <section
      className="flex min-w-0 flex-col xl:h-full"
      aria-labelledby={`home-${title.replaceAll(' ', '-').toLowerCase()}`}
    >
      <h2
        id={`home-${title.replaceAll(' ', '-').toLowerCase()}`}
        className={`mb-4 min-h-11 items-center font-agrandir text-xl font-medium sm:text-2xl ${headingClassName}`}
      >
        {title}
      </h2>
      {/* Phones run the card edge to edge, so its rows keep the page gutter as their only inset. */}
      <div
        data-scroll-container
        className={`card max-sm:-mx-4 max-sm:rounded-none max-sm:border-x-0 max-h-[70svh] min-h-[420px] overflow-y-auto md:h-[calc(100svh-12rem)] md:max-h-none md:min-h-[520px] ${panelClassName}`}
      >
        {children}
      </div>
    </section>
  )
}

function ProjectRows({ cards }: { cards: TrendingCard[] }) {
  if (!cards.length) return <EmptyProjects />
  const repeated = repeatedNames(cards)
  return (
    <ol className="divide-y divide-smoke-100">
      {cards.map((card, index) => (
        <li key={card.key}>
          <ProjectLink
            href={card.href}
            projectHint={{ name: card.name, logoUri: card.logoUri, tagline: card.tagline }}
            className="group flex h-28 items-center gap-3 px-4 py-3"
            aria-label={`Open ${card.name}`}
          >
            <span className="w-5 shrink-0 text-xs tabular-nums text-smoke-500">
              {index + 1}
            </span>
            <ProjectLogo
              name={card.name}
              logoUri={card.logoUri}
              size={40}
              eager={index < 4}
            />
            <span className="min-w-0 flex-1">
              <ProjectRowName
                name={card.name}
                projectId={card.projectId}
                repeated={repeated.has(card.name)}
              />
              <span className="mt-0.5 block text-xs leading-snug text-smoke-600">
                <span className="block">
                  Payments:{' '}
                  <span className="tabular-nums text-smoke-700">
                    {card.paymentsCount.toLocaleString('en-US')}
                  </span>
                </span>
                <span className="block">
                  Volume:{' '}
                  <span className="tabular-nums text-smoke-700">
                    {formatUsd18(card.volumeUsd, { compact: true })}
                  </span>
                </span>
              </span>
            </span>
            <span className="flex shrink-0 flex-col items-center -space-y-1">
              {[...new Set(card.chainIds)].map((chainId, index) => (
                <span key={chainId} className="relative flex" style={{ zIndex: card.chainIds.length - index }}>
                  <ChainIcon chainId={chainId} size={16} standalone />
                </span>
              ))}
            </span>
          </ProjectLink>
        </li>
      ))}
    </ol>
  )
}

function NewProjectRows({ projects }: { projects: NewProject[] }) {
  if (!projects.length) return <EmptyProjects />
  const repeated = repeatedNames(projects)
  return (
    <ol className="divide-y divide-smoke-100">
      {projects.map((project, index) => (
        <li key={project.key}>
          <ProjectLink
            href={project.href}
            projectHint={{ name: project.name, logoUri: project.logoUri, tagline: project.tagline }}
            className="group flex h-28 items-center gap-3 px-4 py-3"
            aria-label={`Open ${project.name}`}
          >
            <span className="w-5 shrink-0 text-xs tabular-nums text-smoke-500">
              {index + 1}
            </span>
            <ProjectLogo
              name={project.name}
              logoUri={project.logoUri}
              size={40}
              eager={index < 4}
            />
            <span className="min-w-0 flex-1">
              <ProjectRowName
                name={project.name}
                projectId={project.projectId}
                repeated={repeated.has(project.name)}
              />
              <span className="mt-0.5 block text-xs text-smoke-600">
                Launched:{' '}
                <span className="tabular-nums text-smoke-700">
                  {formatLaunched(project.createdAt)}
                </span>
              </span>
            </span>
          </ProjectLink>
        </li>
      ))}
    </ol>
  )
}

function formatLaunched(createdAt: number): string {
  const ago = timeAgo(createdAt)
  return ago === 'now' ? 'just now' : `${ago} ago`
}

function EmptyProjects() {
  return (
    <p className="flex min-h-[420px] items-center justify-center px-6 text-center text-sm text-smoke-600">
      Projects are temporarily unavailable.
    </p>
  )
}

function HeroColumn() {
  return (
    <section className="flex min-h-[460px] flex-col overflow-hidden px-6 pb-6 pt-1 text-center sm:pt-6 xl:h-[calc(100svh-9rem)] xl:min-h-0 xl:justify-center xl:p-3">
      {/* Phones keep the illustration close under the header; wider screens
          let it drop toward the headline. */}
      <div className="mb-3 translate-y-2 sm:translate-y-8 xl:flex xl:min-h-0 xl:items-end xl:justify-center">
        <Image
          src={juiceboxHero}
          alt=""
          priority
          sizes="(min-width: 1280px) 360px, 280px"
          className="mx-auto mb-2 h-auto w-full max-w-[330px] xl:mb-0 xl:max-h-[390px] xl:max-w-[390px] xl:object-contain"
        />
      </div>
      <div className="mx-auto w-full shrink-0 [container-type:inline-size]">
        {/* Phones scale the type to hold one line. Wider layouts can put the hero in a
            narrow column, where the nowrap segments allow "Fund your / thing" only. */}
        <h1 className="whitespace-nowrap font-agrandir-wide text-[min(10.5cqw,2.25rem)] font-bold leading-[1.05] sm:whitespace-normal sm:text-[min(12cqw,3rem)] xl:text-[min(12cqw,5.5svh,3.75rem)]">
          <span className="whitespace-nowrap">Fund your</span>{' '}
          <span className="whitespace-nowrap">thing</span>
        </h1>
        {/* Phones hold the first clause on one line and the rest on the next. */}
        <p className="mx-auto mt-5 max-w-xl text-[min(4.8cqw,1rem)] leading-relaxed text-smoke-700 sm:text-balance sm:text-base xl:mt-2">
          <span className="max-sm:whitespace-nowrap">{ONE_LINER_LEAD}</span>{' '}
          <span className="max-sm:whitespace-nowrap">{ONE_LINER_REST}</span>
        </p>
        {/* /create is the heaviest route (~70 KiB); fetch it on click, not on view. */}
        <Link
          href="/create"
          prefetch={false}
          className="btn-primary mt-7 inline-flex min-h-[48px] items-center px-7 text-sm xl:mt-4"
        >
          Start a project
        </Link>
        <AuditPromptLink className="mt-8 text-sm text-smoke-600 xl:mt-6" />
      </div>
    </section>
  )
}

export default function HomePage() {
  return (
    <>
      <HomepageDiscovery />
      <div className="mx-auto max-w-6xl px-4 sm:px-6">
        <FruitSeparator />
      </div>

      <section aria-labelledby="trusted-by" className="mx-auto max-w-6xl px-4 pt-16 sm:px-6 sm:pt-20">
        <h2
          id="trusted-by"
          className="text-center font-agrandir-wide text-4xl font-bold leading-tight sm:text-6xl"
        >
          Trusted by the boldest
        </h2>
        {/* One line when it fits, otherwise break after "financing". */}
        <p className="mx-auto mt-5 max-w-4xl text-center text-[min(4vw,1rem)] leading-relaxed text-smoke-700 sm:text-lg">
          <span className="whitespace-nowrap max-sm:block">Juicebox has powered $210m+ of financing</span>{' '}
          <span className="whitespace-nowrap max-sm:block">across thousands of projects since 2021.</span>
        </p>
        <ul className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {TRUSTED_BY.map(project => (
            <li key={project.name} className="rounded-xl border border-smoke-200 p-5">
              <div className="flex items-center gap-3">
                <Image
                  src={project.logo}
                  alt=""
                  sizes="40px"
                  className="h-10 w-10 shrink-0 rounded-lg object-contain"
                />
                <h3 className="font-agrandir text-xl font-medium text-ink">{project.name}</h3>
              </div>
              <p className="mt-3 text-sm leading-relaxed text-smoke-700 sm:text-base">
                {project.description}
              </p>
            </li>
          ))}
        </ul>
      </section>

      <section aria-labelledby="why-juicebox">
        <div className="mx-auto max-w-6xl px-4 pb-16 pt-16 sm:px-6 sm:pb-24 sm:pt-20">
          <h2
            id="why-juicebox"
            className="text-center font-agrandir-wide text-4xl font-bold leading-tight sm:text-6xl"
          >
            Why Juicebox?
          </h2>
          <p className="mx-auto mt-5 max-w-4xl text-center font-agrandir text-xl font-medium leading-snug text-smoke-700 sm:text-2xl">
            Open source businesses, campaigns, and indie projects actually
            want to:
          </p>

          <ol className="mx-auto mt-10 w-fit max-w-5xl list-decimal space-y-5 pl-8 marker:font-agrandir marker:text-lg marker:font-medium marker:text-bluebs-600">
            {WHY_JUICEBOX_POINTS.map(point => (
              <li key={point} className="pl-2 text-sm leading-relaxed text-smoke-800 sm:text-base">
                {point}
              </li>
            ))}
          </ol>

          <div className="mt-20 sm:mt-28">
            <h3 className="mx-auto max-w-5xl text-center font-agrandir-wide text-3xl font-bold leading-tight sm:text-5xl">
              For all projects, from startup{' '}
              <span className="whitespace-nowrap">to scale</span>
            </h3>
            <p className="mx-auto mt-4 max-w-xl text-center text-base leading-relaxed text-smoke-700 sm:text-lg">
              Start simply, add powerful tools when you need them, and keep the
              important rules visible to everyone along the way.
            </p>

            <div className="mt-12 grid gap-x-16 gap-y-20 md:grid-cols-2 sm:mt-16 sm:gap-y-28">
              {JUICEBOX_FEATURES.map(feature => {
                const isWide = 'wide' in feature && feature.wide
                const isReversed = 'reverse' in feature && feature.reverse
                const art = feature.art
                const imageSizeClass =
                  'imageMaxWidth' in feature
                    ? feature.imageMaxWidth
                    : art === 'wide'
                      ? isWide
                        ? 'max-w-[560px]'
                        : 'max-w-[480px]'
                      : art === 'tall'
                        ? isWide
                          ? 'max-w-[420px]'
                          : 'max-w-[320px]'
                        : isWide
                          ? 'max-w-[440px]'
                          : 'max-w-[340px]'

                return (
                  <article
                    key={feature.title}
                    className={`grid items-center px-2 sm:px-6 ${
                      isWide
                        ? 'min-h-[400px] gap-10 py-8 md:col-span-2 sm:py-10 lg:grid-cols-[minmax(0,1fr)_minmax(300px,520px)]'
                        : 'content-between gap-10 py-10 sm:min-h-[500px] sm:grid-rows-[1fr_auto] sm:py-14'
                    }`}
                  >
                    <div
                      className={
                        isWide
                          ? isReversed
                            ? 'order-2 lg:order-2'
                            : 'order-2 lg:order-1'
                          : 'order-2'
                      }
                    >
                      <h4 className="font-agrandir text-2xl font-medium text-ink">
                        {feature.title}
                      </h4>
                      <p className="mt-4 text-base leading-relaxed text-smoke-700 sm:text-lg">
                        {feature.description}
                      </p>
                    </div>
                    <Image
                      src={feature.illustration}
                      alt=""
                      aria-hidden
                      sizes={
                        isWide
                          ? '(min-width: 1024px) 520px, (min-width: 640px) 44vw, 84vw'
                          : '(min-width: 768px) 40vw, 84vw'
                      }
                      className={`order-1 h-auto w-full justify-self-center select-none object-contain ${imageSizeClass} ${
                        isWide ? (isReversed ? 'lg:order-1' : 'lg:order-2') : ''
                      }`}
                    />
                  </article>
                )
              })}
            </div>
          </div>
        </div>
      </section>
      <PowerYourPlatform />
    </>
  )
}
