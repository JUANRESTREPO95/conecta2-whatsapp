# Conecta2 WhatsApp

Puente de WhatsApp para los pedidos web de Conecta2. Un contenedor por
empresa.

- Vincula el WhatsApp del negocio con un QR (Baileys, como un dispositivo
  vinculado más; no requiere Hermes ni un agente de IA).
- Consulta el panel por los pedidos web pendientes de aviso.
- Envía el mensaje configurado al cliente y marca el pedido en el panel.
- Si WhatsApp falla, el pedido no se pierde: queda con estado de WhatsApp
  `error` para revisarlo.

## Variables

| Variable | Para qué | Por defecto |
|---|---|---|
| `WH_PASSWORD` | Clave para entrar al panel de este contenedor | `cambiar123` |
| `PORT` | Puerto del panel | `8080` |
| `DATA_DIR` | Datos persistentes (sesión y configuración) | `/data` |

En Coolify, montar un volumen en `/data` y definir `WH_PASSWORD`.

## Uso

1. Abrir el panel, entrar con `WH_PASSWORD`.
2. Escanear el QR desde WhatsApp → **Dispositivos vinculados**.
3. En **Pedidos web**, poner:
   - URL del panel de Conecta2 (ej. `https://panel.barujcosmetics.com`).
   - Token del agente del panel.
   - Mensaje, con `{nombre}` y `{numero}`.
   - Prefijo del país (57 para Colombia).
   - Activar el envío automático.
4. Probar con un teléfono y luego enviar un pedido de prueba desde la web.

El contenedor consulta el panel cada 30 segundos.

## Contrato con el panel

El panel debe tener dos rutas autenticadas con el token del agente:

```http
GET /api/web/whatsapp-pendientes
Authorization: Bearer <token>

{"ok": true, "pedidos": [
  {"id": 12, "numero": "WEB-20260012", "cliente_nombre": "Ana",
   "web_telefono": "3001234567", "creado": "..."}
]}
```

```http
POST /api/web/whatsapp-estado
Authorization: Bearer <token>
Content-Type: application/json

{"id": 12, "estado": "enviado"}   // o "error", con "error": "..."
```

## Docker

```bash
docker build -t conecta2-whatsapp .
docker run -d --name conecta2-whatsapp \
  -p 8080:8080 \
  -e WH_PASSWORD='una-clave-larga' \
  -v whatsapp-datos:/data \
  conecta2-whatsapp
```

En Coolify: nueva aplicación desde el repo, build pack **Dockerfile**,
puerto **8080**, volumen persistente en **/data** y variable
**WH_PASSWORD**.

## Seguridad

- El puente de WhatsApp escucha solo en `127.0.0.1` dentro del contenedor;
  el único acceso externo es el panel de este contenedor, protegido con
  clave.
- El token del panel se guarda en `/data/config.json` con permisos privados.
- No expongas este panel sin HTTPS: en Coolify usa el dominio con
  certificado y la contraseña.
- Enviar mensajes a números que no esperan el mensaje puede hacer que
  WhatsApp restrinja la cuenta. Este uso es para avisos de pedidos.

## Nota

El puente se apoya en el proyecto abierto `@whiskeysockets/baileys`.

## Branding

El color por defecto es azul (`#1e40af`). Al guardar la URL del panel, la app
lee `/login` de ese panel y toma automáticamente:

- el color principal (`--primario`),
- el logo,
- el nombre de la empresa.

Así cada instalación queda con la identidad visual de su empresa.
