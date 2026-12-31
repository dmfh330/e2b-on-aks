"""Replay telemetry, delivery failures and alert recovery without a receiver or cluster."""

import importlib.util
import json
from pathlib import Path
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('monitor', Path(__file__).parents[1] / 'charts/e2b/files/ops-monitor.py')
monitor = importlib.util.module_from_spec(spec)
spec.loader.exec_module(monitor)


class MonitorTest(unittest.TestCase):
    def test_capacity_excludes_standby_and_reserved_pages(self):
        stats = dict(hugePageSizeBytes=2 * monitor.MIB, hugePagesTotal=3072, hugePagesUsed=2800,
                     hugePagesReserved=128, allocatedMemoryBytes=0)
        values = {}
        monitor.capacity([dict(status='ready', metrics=stats), dict(status='standby')], values)
        self.assertEqual(values, {'readyNodes': 1, 'largestFreeMiB': 288})
        self.assertEqual(monitor.evaluate(values), ['fewer-than-two-ready-nodes', 'sandbox-memory-low'])

    def test_samples_cover_each_counter_reset_and_skip_the_initial_total(self):
        counts = [dict(series='a', temporality=mode, start=start, counts=[value])
                  for mode, start, value in [(2, 1, 140), (2, 1, 143), (2, 1, 1), (2, 2, 8), (1, 3, 4)]]
        self.assertEqual([v for _, v in monitor.deltas(counts)], [[3], [1], [8], [4]])

    def test_histogram_and_failure_thresholds(self):
        data = [dict(series=i, temporality=1, start=1, bounds=[5000, 10000], counts=counts, op=op, status=code)
                for i, (op, code, counts) in enumerate([('create', 201, [18, 1, 0]), ('create', 503, [0, 1, 0]),
                                                         ('pause', 500, [1, 0, 0]), ('resume', 400, [0, 0, 1])])]
        values = {}
        monitor.latency(data, values)
        self.assertEqual(values['createP95UpperMs'], 10000)
        self.assertEqual(monitor.evaluate(values), ['create-server-errors', 'pause-server-errors', 'slow-sandbox-creation'])
        self.assertEqual(monitor.evaluate({'createRequests': 1, 'createP95Overflow': True}), [])

    def test_unavailable_sources_do_not_report_healthy(self):
        with patch.dict(monitor.os.environ, AUTOSCALER='true', OTEL='true', ADMIN_TOKEN='sample'), \
                patch.object(monitor, 'fetch', side_effect=TimeoutError), patch.object(monitor, 'query', side_effect=TimeoutError):
            _, signals = monitor.inspect(1000, {'heartbeat': '750'})
        self.assertEqual(signals, ['autoscaler-stale', 'clickhouse-disk-unavailable', 'node-metrics-unavailable',
                                   'service-metrics-unavailable'])

    def test_repeat_cooldown_recovery_and_failed_delivery(self):
        alarms = monitor.evaluate({'diskUsedPercent': 82, 'buildFailures': 1})
        self.assertEqual(alarms, ['clickhouse-disk-high', 'template-build-failed'])
        previous = {'signals': ','.join(alarms), 'sent': '1000'}
        with patch.dict(monitor.os.environ, WEBHOOK_URL='https://example.invalid/notifications'), \
                patch.object(monitor, 'fetch') as send, patch.object(monitor, 'state') as save:
            self.assertFalse(monitor.notify(2000, previous, {}, alarms))
            self.assertTrue(monitor.notify(4600, previous, {}, alarms))
            self.assertTrue(monitor.notify(4700, previous, {}, []))
            self.assertEqual(json.loads(send.call_args.args[2])['status'], 'healthy')
            self.assertEqual(save.call_count, 2)
            send.side_effect = TimeoutError
            with self.assertRaises(TimeoutError):
                monitor.notify(5000, {}, {}, alarms)
            self.assertEqual(save.call_count, 2)
