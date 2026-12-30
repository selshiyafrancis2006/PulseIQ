# Installation and troubleshooting

Install with the [quick start](../README.md#quick-start). Start every diagnosis with:

```bash
docker compose ps
docker compose logs --tail=50 backend
```

| Problem | What to do |
| --- | --- |
| <http://localhost:8080> does not open | Run `docker compose ps`; `frontend` starts only once `backend` is healthy. If the port is taken, set `WEB_PORT=8081` in a `.env` next to `docker-compose.yml`. |
| `docker compose up` rejects the file | Update to Docker Compose 2.24 or newer (`docker compose version`). |
| Backend cannot sign in to the database | `POSTGRES_PASSWORD` was changed after the first start. The database keeps the first one: put it back, or change it inside PostgreSQL too. |
| Host stays **Pending** | The agent has not reported. Run `docker compose logs agent` and check `API_KEY` in `agent/.env`. |
| Agent is rejected | The key is wrong or was regenerated. Use **New key** on the Hosts page, update `agent/.env`, then `docker compose --profile agent up -d`. |
| Forgotten password | See [forgotten passwords](setup.md#forgotten-passwords). |
| Monitor address is refused | Private addresses are blocked by default. See [private monitor targets](setup.md#private-monitor-targets). |
| No alert emails | Configure SMTP ([settings](setup.md#email-notifications-smtp)) and add a channel under **Settings**. |

`docker compose down` keeps your data. `docker compose down -v` **deletes** the database and the generated secrets.

Still stuck? See [deployment](deployment.md) and [backup and restore](backup.md).
