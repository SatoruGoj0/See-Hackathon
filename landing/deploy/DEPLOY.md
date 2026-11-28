# Как запустить SEE на своём сервере

Инструкция для Ubuntu 22.04 или 24.04. Займёт примерно полчаса.

## Как это устроено

```
браузер ──HTTPS──> nginx ─┬─ /api/*  ──> API (порт 8787) ──> общая база SEE (Postgres)
                          └─ всё остальное ──> веб-приложение (порт 3000)
```

API и веб-приложение запускаются в Docker. nginx стоит перед ними, отвечает за HTTPS
и раздаёт запросы. Снаружи открыты только порты 80 и 443.

База — общая база SEE: её схема лежит в корне репозитория, в `migrations/`.
Есть два варианта:
- **База в Docker на этом же сервере.** Проще всего для начала: в `.env` стоит `COMPOSE_PROFILES=db`,
  и `docker compose` сам поднимает Postgres и применяет миграции.
- **Отдельный сервер базы** (как в README корня репозитория). Тогда в `.env` вместо
  `COMPOSE_PROFILES` указывается `DATABASE_URL`, а сертификат сервера базы кладётся в `certs/root.crt`.

Вход в приложение: по почте и паролю или через Google. Регистрироваться можно с 16 лет.

## Что понадобится

- сервер с Ubuntu и пользователем с правами sudo (не root);
- домен, у которого A-запись указывает на IP сервера;
- аккаунт Google для настройки входа.

## Шаг 1. Подготовить сервер

```bash
sudo apt update && sudo apt upgrade -y
sudo apt install -y nginx certbot python3-certbot-nginx unattended-upgrades fail2ban
```

Закройте всё, кроме SSH и веба:

```bash
sudo ufw allow OpenSSH
sudo ufw allow 'Nginx Full'
sudo ufw enable
```

Если вы уже входите на сервер по SSH-ключу, отключите вход по паролю:

```bash
sudo sed -i 's/^#\?PasswordAuthentication.*/PasswordAuthentication no/; s/^#\?PermitRootLogin.*/PermitRootLogin no/' /etc/ssh/sshd_config
sudo systemctl restart ssh
```

## Шаг 2. Настроить вход через Google

В [Google Cloud Console](https://console.cloud.google.com/apis/credentials):

1. **Create credentials → OAuth client ID → Web application.**
2. В **Authorized JavaScript origins** добавьте `https://ваш-домен`.
3. В **Authorized redirect URIs** добавьте `https://ваш-домен/api/auth/google/callback`.
4. Сохраните **Client ID** и **Client secret**, они понадобятся на следующем шаге.

На странице **OAuth consent screen** укажите название, почту и домен. Пока приложение
в статусе Testing, войти смогут только адреса из списка test users. Чтобы пускать всех,
нажмите **Publish app**.

## Шаг 3. Запустить приложение

Удобнее всего обновлять приложение через `git push`: один раз настраиваете сервер,
дальше выкладываете новую версию одной командой. Как это сделать, описано в
[`deploy/git/README.md`](git/README.md). Скрипт оттуда выполняет всё, что описано ниже, сам.

Если хотите запустить вручную:

```bash
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker $USER          # затем выйдите и зайдите на сервер заново

sudo mkdir -p /opt/see && sudo chown $USER /opt/see
# скопируйте проект в /opt/see (git clone, scp или архив)
cd /opt/see
cp .env.example .env && chmod 600 .env
nano .env
```

Что заполнить в `.env`:

| Переменная | Что указать |
| --- | --- |
| `APP_URL` | адрес сайта, например `https://app.getseeapp.com` |
| `ENCRYPTION_KEYS` | `1:` и ключ из `openssl rand -base64 32`. Тот же ключ, что у чат-сервиса |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | данные из шага 2. Можно оставить пустыми: тогда работает только вход по почте |
| `POSTGRES_PASSWORD`, `SEE_OWNER_PASSWORD`, `SEE_APP_PASSWORD` | для базы в Docker: три разных длинных пароля, например из `openssl rand -hex 24` |
| `DATABASE_URL` | только для отдельного сервера базы, вместо `COMPOSE_PROFILES=db` |
| `RESEND_API_KEY`, `EMAIL_FROM` | ключ Resend и адрес отправителя для писем (подтверждение почты, сброс пароля). Без ключа письма печатаются в лог API |

**Сохраните `ENCRYPTION_KEYS` в надёжном месте.** Без этого ключа сообщения в чатах и интро
прочитать нельзя.

Запустите:

```bash
docker compose up -d --build
```

Первая сборка занимает 3–5 минут. Проверить, что всё поднялось:

```bash
docker compose ps                        # у db и api статус healthy, migrate завершился (Exited 0)
curl http://127.0.0.1:8787/api/health    # {"ok":true}
curl -I http://127.0.0.1:3000            # HTTP/1.1 200
```

Таблицы создаёт сервис `migrate`: он применяет файлы из `migrations/` в корне репозитория.
Миграция `0005` удаляет старые демо-Spaces и посты. Spaces создаёт сервис матчинга.

### Письма через Resend

1. В [Resend](https://resend.com/domains) нажмите **Add Domain** и укажите `getseeapp.com`.
2. Resend покажет несколько DNS-записей (MX, TXT для SPF и DKIM). DNS домена ведётся в Vercel,
   поэтому добавьте их там: **Vercel → Domains → getseeapp.com → DNS Records**, каждую запись
   с теми же типом, именем и значением.
3. Дождитесь статуса **Verified** в Resend (обычно несколько минут).
4. В **API Keys** создайте ключ с правом **Sending access** и впишите его в `.env` как `RESEND_API_KEY`.
5. `docker compose up -d --force-recreate api`.

Проверка: зарегистрируйтесь по почте, письмо со ссылкой должно прийти за минуту.
Если письма нет, ошибка будет в `docker compose logs api` (строка `Confirmation email failed`).

## Шаг 4. Подключить домен и HTTPS

```bash
sudo mkdir -p /etc/nginx/snippets
sudo cp deploy/security-headers.conf /etc/nginx/snippets/see-security-headers.conf
sudo cp deploy/nginx.conf /etc/nginx/sites-available/see
sudo sed -i 's/example.com/ваш-домен/g' /etc/nginx/sites-available/see
sudo ln -s /etc/nginx/sites-available/see /etc/nginx/sites-enabled/
sudo rm -f /etc/nginx/sites-enabled/default
sudo nginx -t && sudo systemctl reload nginx
sudo certbot --nginx -d ваш-домен -d www.ваш-домен --redirect
```

Сертификат certbot продлевает сам.

## Шаг 5. Проверить сайт

- [ ] `https://ваш-домен` открывается, в консоли браузера нет ошибок.
- [ ] «Continue with Google» ведёт на онбординг, после него открывается лента.
- [ ] При повторном входе сразу открывается лента; после Sign out — страница входа.
- [ ] В ленте можно написать пост, поставить лайк и оставить комментарий.
- [ ] В Space работают чат и игры; из Space можно выйти через меню «⋯».
- [ ] Изменения в профиле сохраняются после перезагрузки страницы.
- [ ] Кнопка «Use test account» работает.
- [ ] `curl https://ваш-домен/api/me` отвечает 401.

## Обновление

```bash
cd /opt/see
git pull                         # или скопируйте новую версию
docker compose up -d --build
```

Если в новой версии есть новые файлы в `migrations/`, сервис `migrate` применит их сам.

## Резервные копии базы

Ежедневная копия в 03:30, хранится 14 дней:

```bash
sudo mkdir -p /var/backups/see && sudo chown $USER /var/backups/see
( crontab -l 2>/dev/null; echo '30 3 * * * cd /opt/see && docker compose exec -T db pg_dump -U postgres see | gzip > /var/backups/see/see-$(date +\%F).sql.gz && find /var/backups/see -mtime +14 -delete' ) | crontab -
```

Восстановить из копии:

```bash
gunzip -c /var/backups/see/see-2026-11-28.sql.gz | docker compose exec -T db psql -U postgres see
```

Храните копии не только на этом сервере.

## Если что-то не работает

| Что видите | Где смотреть |
| --- | --- |
| Сайт не открывается | `sudo nginx -t`, `sudo tail /var/log/nginx/error.log` |
| 502 Bad Gateway | `docker compose ps`, `docker compose logs --tail=100 web api` |
| Вход через Google возвращает на `/auth?error=1` | redirect URI в Google должен совпадать с `APP_URL` до символа |
| API не стартует | `docker compose logs api`: обычно пустая переменная в `.env` |
| `migrate` завершился с ошибкой | `docker compose logs migrate`: какая миграция и почему |
| Вход по почте пишет «Too many attempts» | 10 неверных паролей подряд: вход для этой почты закрыт на 15 минут |
| Не приходят письма | `docker compose logs api`; домен в Resend должен быть Verified, `EMAIL_FROM` на этом домене |

## Закрепить версии пакетов

Версии в `package.json` указаны точно. Чтобы и вложенные зависимости не менялись
от сборки к сборке, один раз выполните у себя на компьютере и закоммитьте результат:

```bash
bun install                    # обновит bun.lock
cd server && npm install       # создаст server/package-lock.json
```

## Переход со старой версии (своя база приложения)

Раньше у приложения была своя база с другими таблицами. Новая версия использует общую базу SEE
и хранит её в другом томе Docker (`see_shared_db`), поэтому старые данные не подхватываются.
В старой базе были только тестовые аккаунты, так что переносить нечего:

```bash
cd ~/See-Hackathon/landing          # или /opt/see/landing
docker compose down
docker volume ls | grep pgdata      # старый том, например landing_pgdata
docker volume rm landing_pgdata     # удалить старую базу
nano .env                           # добавить ENCRYPTION_KEYS, SEE_OWNER_PASSWORD, SEE_APP_PASSWORD, COMPOSE_PROFILES=db
docker compose up -d --build
```

## Без Docker

Если Docker не подходит, всё можно запустить через systemd. Репозиторий лежит в `/opt/see`,
приложение — в `/opt/see/landing`.

```bash
sudo apt install -y postgresql
sudo -u postgres psql -f /opt/see/server/roles.sql
sudo -u postgres psql -c '\password see_owner' -c '\password see_app'
DATABASE_URL=postgres://see_owner:пароль@localhost/see /opt/see/scripts/migrate.sh

curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash - && sudo apt install -y nodejs
curl -fsSL https://bun.sh/install | bash
sudo useradd -r -s /usr/sbin/nologin see

cd /opt/see/landing/server && npm install --omit=dev
cp .env.example .env && nano .env       # DATABASE_URL (роль see_app), APP_URL, ENCRYPTION_KEYS, данные Google
cd /opt/see/landing && bun install && NITRO_PRESET=node-server bun run build

sudo chown -R see:see /opt/see && sudo chmod 600 /opt/see/landing/server/.env
sudo cp deploy/see-api.service deploy/see-web.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now see-api see-web
```

Дальше настройте nginx и HTTPS так же, как в шаге 4.
