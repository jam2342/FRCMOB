from __future__ import annotations

import unittest



class DatabaseLocalhostGuardTests(unittest.TestCase):
    def test_localhost_detection(self):
        from app.main import _database_url_targets_localhost

        self.assertTrue(
            _database_url_targets_localhost(
                "postgresql+psycopg://postgres:postgres@localhost:5432/frc"
            )
        )
        self.assertTrue(
            _database_url_targets_localhost("postgresql+psycopg://u:p@127.0.0.1/db")
        )
        self.assertFalse(
            _database_url_targets_localhost(
                "postgresql+psycopg://u:p@db.prod.internal:5432/frc"
            )
        )
        self.assertFalse(_database_url_targets_localhost(""))


if __name__ == "__main__":
    unittest.main()
