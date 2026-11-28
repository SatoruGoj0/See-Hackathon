# Как запустить SEE на своём сервере

Инструкция для Ubuntu 22.04 или 24.04. Займёт примерно полчаса.

## Как это устроено

```
браузер ──HTTPS──> nginx ─┬─ /api/*  ──> API (порт 8787) ──> Postgres
                          └─ всё остальное ──> веб-приложение (порт 3000)
```

API, веб-приложение и база запускаются в Docker одной командой. nginx стоит перед ними,
отвечает за HTTPS и раздаёт запросы. Снаружи открыты только порты 80 и 443.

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

В `.env` заполните четыре строки:

| Переменная | Что указать |
| --- | --- |
| `APP_URL` | адрес сайта, например `https://see.example.com` |
| `POSTGRES_PASSWORD` | любой длинный пароль, например вывод `openssl rand -hex 24` |
| `GOOGLE_CLIENT_ID` | Client ID из шага 2 |
| `GOOGLE_CLIENT_SECRET` | Client secret из шага 2 |

Запустите:

```bash
docker compose up -d --build
```

Первая сборка занимает 3–5 минут. Проверить, что всё поднялось:

```bash
docker compose ps                        # у db и api статус healthy
curl http://127.0.0.1:8787/api/health    # {"ok":true}
curl -I http://127.0.0.1:3000            # HTTP/1.1 200
```

Таблицы в базе API создаёт сам при первом запуске.

## Шаг 4. Подключить домен и HTTPS

```bash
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

Если в новой версии менялась база, API обновит её сам при запуске.

## Резервные копии базы

Ежедневная копия в 03:30, хранится 14 дней:

```bash
sudo mkdir -p /var/backups/see && sudo chown $USER /var/backups/see
( crontab -l 2>/dev/null; echo '30 3 * * * cd /opt/see && docker compose exec -T db pg_dump -U see see | gzip > /var/backups/see/see-$(date +\%F).sql.gz && find /var/backups/see -mtime +14 -delete' ) | crontab -
```

Восстановить из копии:

```bash
gunzip -c /var/backups/see/see-2026-11-28.sql.gz | docker compose exec -T db psql -U see see
```

Храните копии не только на этом сервере.

## Если что-то не работает

| Что видите | Где смотреть |
| --- | --- |
| Сайт не открывается | `sudo nginx -t`, `sudo tail /var/log/nginx/error.log` |
| 502 Bad Gateway | `docker compose ps`, `docker compose logs --tail=100 web api` |
| Вход через Google возвращает на `/auth?error=1` | redirect URI в Google должен совпадать с `APP_URL` до символа |
| API не стартует | `docker compose logs api`: обычно пустая переменная в `.env` |

## Закрепить версии пакетов

Версии в `package.json` указаны точно. Чтобы и вложенные зависимости не менялись
от сборки к сборке, один раз выполните у себя на компьютере и закоммитьте результат:

```bash
bun install                    # обновит bun.lock
cd server && npm install       # создаст server/package-lock.json
```

## Без Docker

Если Docker не подходит, всё можно запустить через systemd:

```bash
sudo apt install -y postgresql
sudo -u postgres psql -c "CREATE USER see PASSWORD 'пароль';" -c "CREATE DATABASE see OWNER see;"
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash - && sudo apt install -y nodejs
curl -fsSL https://bun.sh/install | bash
sudo useradd -r -s /usr/sbin/nologin see

# проект лежит в /opt/see
cd /opt/see/server && npm install --omit=dev
cp .env.example .env && nano .env       # DATABASE_URL, APP_URL, данные Google
cd /opt/see && bun install && NITRO_PRESET=node-server bun run build

sudo chown -R see:see /opt/see && sudo chmod 600 /opt/see/server/.env
sudo cp deploy/see-api.service deploy/see-web.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now see-api see-web
```

Дальше настройте nginx и HTTPS так же, как в шаге 4.
