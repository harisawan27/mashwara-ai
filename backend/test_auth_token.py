import unittest

from security.auth import MIN_ACCESS_TOKEN_EXPIRE_MINUTES, access_token_expiry_minutes


class AccessTokenLifetimeTests(unittest.TestCase):
    def test_default_lifetime_is_at_least_thirty_days(self):
        self.assertEqual(access_token_expiry_minutes(None), 30 * 24 * 60)
        self.assertGreaterEqual(access_token_expiry_minutes(None), MIN_ACCESS_TOKEN_EXPIRE_MINUTES)

    def test_short_environment_value_cannot_shorten_session(self):
        self.assertEqual(access_token_expiry_minutes("60"), MIN_ACCESS_TOKEN_EXPIRE_MINUTES)

    def test_longer_environment_value_is_preserved(self):
        self.assertEqual(access_token_expiry_minutes("60000"), 60000)


if __name__ == "__main__":
    unittest.main()
