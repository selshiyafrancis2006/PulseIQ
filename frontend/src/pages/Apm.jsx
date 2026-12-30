import { useEffect, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import api from '../services/api'
import useHosts from '../hooks/useHosts'
import LoadError from '../components/LoadError'
import HostSelector from '../components/shared/hostSelector'
import ApmRangeSelector from '../components/apm/ApmRangeSelector'
import ApmOverviewCards from '../components/apm/ApmOverviewCards'
import ApmTimeSeriesCharts from '../components/apm/ApmTimeSeriesCharts'
import ApmRequestsTable from '../components/apm/ApmRequestsTable'
import ApmRouteDetail from '../components/apm/ApmRouteDetail'
import ApmServiceSelector from '../components/apm/ApmServiceSelector'
import ApmServicesTable from '../components/apm/ApmServicesTable'
import ErrorGroups from '../components/apm/ErrorGroups'
import {
  DEFAULT_APM_RANGE,
  formatMs,
  formatPercent,
  getApmRange
} from '../utils/apm'

export default function Apm() {

  const {
    hosts, selectedHostId, setSelectedHostId,
    loading: hostsLoading, error: hostsError, refetch: refetchHosts
  } = useHosts()
  const [searchParams] = useSearchParams()
  const deepLinkAppliedRef = useRef(false)

  const [range, setRange] = useState(DEFAULT_APM_RANGE)

  // The route whose drill-down is open. Tagged with its host so switching
  // hosts closes it rather than showing a route from the wrong host.
  const [openRoute, setOpenRoute] = useState(null)
  const activeRoute =
    openRoute && openRoute.hostId === selectedHostId ? openRoute : null

  // The service the page is filtered to ('' = all). Tagged with its host so
  // switching hosts clears it: another host has different services.
  const [serviceChoice, setServiceChoice] = useState(null)
  const service =
    serviceChoice && serviceChoice.hostId === selectedHostId ? serviceChoice.service : ''

  const chooseService = (name) => {
    setServiceChoice({ hostId: selectedHostId, service: name })
    setOpenRoute(null)
  }

  // Apply a shared alert link once, after the host list is available.
  // Do not override later manual host or service selections.
  useEffect(() => {
    if (deepLinkAppliedRef.current || hosts.length === 0) {
      return
    }

    deepLinkAppliedRef.current = true

    const requestedHost = searchParams.get('host')
    const requestedHostId =
      requestedHost && /^\d+$/.test(requestedHost) &&
      Number.isSafeInteger(Number(requestedHost))
        ? Number(requestedHost)
        : null

    const linkedHost = requestedHostId === null
      ? null
      : hosts.find((host) => Number(host.id) === requestedHostId)

    if (linkedHost && linkedHost.id !== selectedHostId) {
      setSelectedHostId(linkedHost.id)
    }
  }, [hosts, searchParams, selectedHostId, setSelectedHostId])

  // The linked service is chosen once, during render, when the hosts arrive.
  const [serviceLinkApplied, setServiceLinkApplied] = useState(false)

  if (!serviceLinkApplied && hosts.length > 0) {
    setServiceLinkApplied(true)

    const requestedHost = searchParams.get('host')
    const requestedService = searchParams.get('service')
    const targetHostId = requestedHost
      ? hosts.find((host) => /^\d+$/.test(requestedHost) && Number(host.id) === Number(requestedHost))?.id
      : selectedHostId ?? hosts[0]?.id

    if (targetHostId && requestedService) {
      setServiceChoice({ hostId: targetHostId, service: requestedService })
    }
  }

  // Services seen on this host in the range (for the selector and the
  // Services table). Tagged like `data` so a slow answer for another host or
  // range is ignored.
  const [servicesData, setServicesData] = useState(null)

  // Everything the page shows, tagged with the host and range it was loaded
  // for. If the tag does not match the current selection the data is stale
  // (a slow response from before the person switched), so it is not shown.
  const [data, setData] = useState(null)

  const rangeConfig = getApmRange(range)
  const selectionKey = `${selectedHostId}:${range}:${service}`
  const ready = data !== null && data.key === selectionKey
  const services =
    servicesData && servicesData.key === `${selectedHostId}:${range}` ? servicesData.items : []

  useEffect(() => {

    if (!selectedHostId) {
      return
    }

    let ignore = false
    const key = `${selectedHostId}:${range}`

    const fetchServices = async () => {

      try {

        const res = await api.get('/apm/services', {
          params: { host_id: selectedHostId, range }
        })

        if (ignore) return

        const items = Array.isArray(res.data?.services) ? res.data.services : []

        setServicesData({ key, items })

      } catch (err) {

        // The service list is a convenience; the rest of the page still works.
        console.error('Failed to fetch APM services:', err)

      }

    }

    fetchServices()

    const interval = setInterval(fetchServices, getApmRange(range).refreshMs)

    return () => {
      ignore = true
      clearInterval(interval)
    }

  }, [selectedHostId, range])

  useEffect(() => {

    if (!selectedHostId) {
      return
    }

    let ignore = false
    const key = `${selectedHostId}:${range}:${service}`
    const params = { host_id: selectedHostId, range }

    if (service) {
      params.service = service
    }

    const fetchData = async () => {

      try {

        const [summaryRes, overviewRes, seriesRes] = await Promise.all([
          api.get('/apm/traces/summary', { params }),
          api.get('/apm/traces/overview', { params }),
          api.get('/apm/traces/timeseries', { params })
        ])

        // A response for a host/range that is no longer selected must not
        // overwrite the one that is.
        if (ignore) return

        setData({
          key,
          summary: summaryRes.data,
          overview: overviewRes.data,
          series: seriesRes.data.points,
          failed: false
        })

      } catch (err) {

        console.error('Failed to fetch APM data:', err)

        if (ignore) return

        // Keep what is already on screen for this selection; only fall back
        // to an empty state when there is nothing to keep.
        setData((previous) =>
          previous && previous.key === key
            ? previous
            : { key, summary: [], overview: null, series: [], failed: true }
        )

      }

    }

    fetchData()

    const interval = setInterval(fetchData, getApmRange(range).refreshMs)

    return () => {
      ignore = true
      clearInterval(interval)
    }

  }, [selectedHostId, range, service])

  const summary = ready ? data.summary : []

  return (
    <div className="space-y-8 text-white">

      {/* HEADER */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold">APM</h1>
          <p className="mt-2 text-gray-400">
            Request latency, throughput and error rate{service ? ` for ${service}` : ''}, over {rangeConfig.description}.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <ApmRangeSelector value={range} onChange={setRange} />

          <ApmServiceSelector
            services={services}
            value={service}
            onChange={chooseService}
          />

          <HostSelector
            hosts={hosts}
            selectedHostId={selectedHostId}
            onChange={setSelectedHostId}
          />
        </div>
      </div>

      {activeRoute ? (
        <ApmRouteDetail
          hostId={selectedHostId}
          method={activeRoute.method}
          route={activeRoute.route}
          range={range}
          service={service}
          onClose={() => setOpenRoute(null)}
        />
      ) : (
        <>
          {/* OVERVIEW */}
          {ready && <ApmOverviewCards overview={data.overview} />}

          {/* TIME SERIES */}
          {ready && <ApmTimeSeriesCharts points={data.series} range={range} />}

          {/* SERVICES */}
          <ApmServicesTable
            services={services}
            selectedService={service}
            onSelect={chooseService}
          />

          {/* ROUTE SUMMARY */}
          <div className="
            bg-[#1a1a1a]
            border border-[#2a2a2a]
            rounded-xl
            overflow-hidden
          ">

            <h2 className="px-5 py-4 text-lg font-semibold border-b border-[#2a2a2a]">
              Routes
            </h2>

            {hostsError && hosts.length === 0 ? (
              <div className="p-5">
                <LoadError message={hostsError} onRetry={() => refetchHosts()} />
              </div>
            ) : hostsLoading === false && hosts.length === 0 ? (
              <p className="p-5 text-sm text-gray-500">
                No hosts yet. Add one under Hosts, then point the APM middleware at its API key.
              </p>
            ) : !ready ? (
              <p className="p-5 text-sm text-gray-500">Loading...</p>
            ) : data.failed ? (
              <p className="p-5 text-sm text-red-400">
                Couldn't load APM data for this host.
              </p>
            ) : summary.length === 0 ? (
              <p className="p-5 text-sm text-gray-500">
                No requests recorded for this host in {rangeConfig.description}. Add the APM
                middleware to an app and point it at this host's API key to see data here.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-[#2a2a2a] text-left text-gray-500 uppercase text-xs tracking-widest">
                      <th className="px-5 py-3">Method</th>
                      <th className="px-5 py-3">Route</th>
                      <th className="px-5 py-3">Requests</th>
                      <th className="px-5 py-3">p50</th>
                      <th className="px-5 py-3">p95</th>
                      <th className="px-5 py-3">p99</th>
                      <th className="px-5 py-3">Max</th>
                      <th className="px-5 py-3">Error rate</th>
                    </tr>
                  </thead>
                  <tbody>
                    {summary.map((row) => (
                      <tr key={`${row.method}-${row.route}`} className="border-b border-[#2a2a2a] last:border-0">
                        <td className="px-5 py-4 font-mono text-xs text-gray-400">{row.method}</td>
                        <td className="px-5 py-4 font-medium">
                          <button
                            type="button"
                            title="Show details for this route"
                            onClick={() => setOpenRoute({
                              hostId: selectedHostId,
                              method: row.method,
                              route: row.route
                            })}
                            className="text-left hover:underline"
                          >
                            {row.route}
                          </button>
                        </td>
                        <td className="px-5 py-4 text-gray-400">{row.request_count}</td>
                        <td className="px-5 py-4">{formatMs(row.p50_duration_ms)}</td>
                        <td className="px-5 py-4">{formatMs(row.p95_duration_ms)}</td>
                        <td className="px-5 py-4">{formatMs(row.p99_duration_ms)}</td>
                        <td className="px-5 py-4 text-gray-400">{formatMs(row.max_duration_ms)}</td>
                        <td className={`px-5 py-4 ${Number(row.error_count) > 0 ? 'text-red-400' : 'text-gray-500'}`}>
                          {formatPercent(row.error_rate)}
                          <span className="ml-2 text-xs text-gray-500">
                            ({row.error_count} 5xx)
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

          </div>

          {/* REQUESTS: latest, slowest and failing, with filters and paging */}
          {selectedHostId && (
            <ApmRequestsTable
              key={`${selectedHostId}:${service}`}
              hostId={selectedHostId}
              range={range}
              service={service}
            />
          )}
        </>
      )}

      {selectedHostId && <ErrorGroups hostId={selectedHostId} />}

    </div>
  )
}
