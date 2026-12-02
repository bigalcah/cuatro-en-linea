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

Las pruebas de interfaz ejecutan Google Chrome en modo headless. Si el ejecutable tiene otro nombre o ubicación, establece `CHROME_BIN`. Las capturas se escriben en `artifacts/`.

## Publicación

El destino previsto es Cloudflare Workers Free con Static Assets y Durable Objects SQLite. La URL del Worker debe servir la interfaz, la API HTTPS y el WebSocket seguro. La publicación requiere acceso a la cuenta Cloudflare del proyecto y credenciales guardadas en el entorno de publicación. Cada versión publicada se identifica por URL, versión del Worker y commit de Git.

La entrega académica aceptada se conserva en el historial como `67d1157234f3dd2e6be6035e0deffc4f03d4e32d`. En un checkout de la evolución, `git rev-parse HEAD` devuelve el commit que se está ejecutando.
