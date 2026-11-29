-- Runs once, when the Docker development database is first created.
-- Creates the disposable database used by `npm test` (TEST_DATABASE_URL).
CREATE DATABASE velluto_test OWNER velluto;
