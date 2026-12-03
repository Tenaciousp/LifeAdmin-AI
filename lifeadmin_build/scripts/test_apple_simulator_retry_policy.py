import unittest

from smoke_apple_simulator import retryable_xctest_infrastructure_stall


class RetryPolicyTests(unittest.TestCase):
    def test_retries_launch_timeout_before_test_starts(self):
        output = "Timed out while launching application via Xcode\\nExecuted 0 tests"
        self.assertTrue(retryable_xctest_infrastructure_stall(output, "testExample"))

    def test_does_not_replay_started_test_after_timeout_summary(self):
        output = (
            "Test Case '-[LifeAdminUITests.LifeAdminUITests testBackup]' started.\\n"
            "Test Case '-[LifeAdminUITests.LifeAdminUITests testBackup]' exceeded execution time allowance of 20 minutes.\\n"
            "Restarting after unexpected exit, crash, or test timeout; summary will include totals from previous launches.\\n"
            "Executed 0 tests, with 0 failures"
        )
        self.assertFalse(retryable_xctest_infrastructure_stall(output, "testBackup"))

    def test_does_not_replay_started_test_after_service_crash(self):
        output = (
            "Test Case '-[LifeAdminUITests.LifeAdminUITests testBackup]' started.\\n"
            "error: unexpected service error: The Xcode build system has crashed"
        )
        self.assertFalse(retryable_xctest_infrastructure_stall(output, "testBackup"))

    def test_retries_xcode_service_crash_before_test_starts(self):
        output = "error: unexpected service error: The Xcode build system has crashed"
        self.assertTrue(retryable_xctest_infrastructure_stall(output, "testBackup"))
