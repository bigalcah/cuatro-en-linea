# Cuatro en Línea

Juego web para dos jugadores y hasta ocho espectadores por sala. La interfaz muestra las jugadas confirmadas y ofrece revancha después de una victoria o un empate.

## Ejecución local

El perfil académico usa Node.js 22.22.2 y sirve la interfaz, la API de mensajes y el flujo de eventos en el mismo origen. El servidor escucha en la interfaz de bucle local y usa el puerto 3000 de forma predeterminada.

```sh
npm start
```

Abre `http://127.0.0.1:3000`. Crea una sala y comparte el código con el segundo jugador. Para probar desde el mismo equipo, abre otra pestaña, introduce un apodo y usa el código para unirte. Usa `PORT` para elegir otro puerto local.

## Pruebas

```sh
npm test
```

Las pruebas de interfaz ejecutan Google Chrome en modo headless. Si el ejecutable tiene otro nombre o ubicación, establece `CHROME_BIN`. Las capturas se escriben en `artifacts/`. La suite ejecuta como máximo dos archivos de pruebas a la vez para limitar los procesos simultáneos de Chrome y Workers; conserva todos los casos y sus límites de espera.

## Perfil Cloudflare en local

```sh
npm ci
npm run dev:workers
npm run build:workers
```

Wrangler 4.170.0 inicia el perfil en `http://127.0.0.1:8787`. También admite `http://localhost:8787`. La API de salud permite distinguir un fallo del servicio de partidas cuando Static Assets sigue disponible. Tras perder la conexión, el cliente intenta reconectar hasta cinco veces consecutivas, con esperas de 250, 500, 1.000, 2.000 y 4.000 ms y un botón de reintento manual al agotarlas.

## Publicación en Workers Free

`wrangler.jsonc` fija la fecha de compatibilidad `2026-12-02`. Static Assets sirve `frontend/` mediante el binding `ASSETS`. El Worker recibe `/api/*` y las rutas desconocidas. El juego usa `/api/health`, `POST /api/rooms`, `GET /api/rooms/:código` y el WebSocket `/api/rooms/:código/socket`. La migración inicial declara `DurableRoom` con SQLite. La base guarda un documento por sala. Las alarmas procesan plazos vencidos por fecha y dan precedencia al jugador rojo si hay empate exacto. Los mensajes y registros de diagnóstico del servicio no imprimen tokens ni apodos.

Confirma primero el plan Workers Free y el origen HTTPS asignado. `npm run deploy:workers` usa `WORKERS_ORIGIN` para restringir los orígenes de producción y `WORKERS_FREE_CONFIRMED=true` para comprobar la confirmación previa del plan. Desde GitHub Actions, configura ambos valores en el entorno `production` y guarda `CLOUDFLARE_ACCOUNT_ID` y `CLOUDFLARE_API_TOKEN` como secretos de ese entorno. El despliegue ejecuta la suite local, etiqueta la versión por commit y comprueba por separado la interfaz, API, WebSocket y partida publicada. `WORKERS_TEST_ORIGIN` indica la URL HTTPS para `npm run test:published`.

La prueba publicada mide desde el envío de cada jugada hasta que los dos jugadores y los ocho espectadores reciben el estado confirmado. Registra versión, origen, entorno cliente, número de jugadas y p95. Al despertar con sockets conectados, el objeto registra `room_wake` con el número de conexiones y la revisión. El evento carece de datos de sesión. Las métricas de cuota provienen de Workers Analytics y Durable Objects Analytics. [Métricas de Durable Objects](https://developers.cloudflare.com/durable-objects/observability/metrics-and-analytics/)

**Cuotas de Workers Free consultadas el 2 de diciembre de 2026.** Workers admite 100.000 solicitudes al día y 10 ms de CPU por solicitud HTTP. Las peticiones que Static Assets resuelve directamente no ejecutan el Worker. La duración HTTP depende de que el cliente siga conectado. [Límites de Workers](https://developers.cloudflare.com/workers/platform/limits/) · [Precios de Workers](https://developers.cloudflare.com/workers/platform/pricing/)

**Cuotas de Durable Objects SQLite.** El plan gratuito incluye 100.000 solicitudes y 13.000 GB-s de duración activa diarios, 5 millones de filas leídas y 100.000 escritas al día, y 5 GB de almacenamiento por cuenta. El límite predeterminado de CPU es de 30 s por invocación. La cuota de lectura se volvió a comprobar el 3 de diciembre de 2026. [Precios de Durable Objects](https://developers.cloudflare.com/durable-objects/platform/pricing/) · [Límites de Durable Objects](https://developers.cloudflare.com/durable-objects/platform/limits/)

La entrega académica aceptada se conserva en el historial como `67d1157234f3dd2e6be6035e0deffc4f03d4e32d`. En un checkout de la evolución, `git rev-parse HEAD` devuelve el commit que se está ejecutando.
