-- Only the PostgreSQL entrypoint receives the cluster administrator password.
\getenv app_password DB_PASSWORD
CREATE ROLE crp_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD :'app_password';
GRANT CONNECT ON DATABASE crp TO crp_app;
GRANT USAGE, CREATE ON SCHEMA public TO crp_app;
