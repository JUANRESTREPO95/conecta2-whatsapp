/* ==========================================================================
   Conecta2 WhatsApp — puente de WhatsApp para pedidos web
   --------------------------------------------------------------------------
   Un contenedor por empresa:
   - Mantiene la sesión de WhatsApp (Baileys) y muestra el QR para vincular.
   - Consulta el panel por los pedidos web pendientes de aviso.
   - Envía el mensaje configurado y marca el pedido en el panel.
   ========================================================================== */

"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { spawn } = require("node:child_process");

const express = require("express");
const QRCode = require("qrcode");

const RAIZ = __dirname;
const DATOS = process.env.DATA_DIR || path.join(RAIZ, "datos");
const ARCHIVO_CONFIG = path.join(DATOS, "config.json");
const ARCHIVO_SECRETO = path.join(DATOS, "secreto");
const SESION_WHATSAPP = path.join(DATOS, "whatsapp", "sesion");
const PUERTO = Number(process.env.PORT || 8080);
const PUERTO_PUENTE = Number(process.env.BRIDGE_PORT || 3199);
const CLAVE = String(process.env.WH_PASSWORD || "cambiar123");
const BRIDGE = path.join(RAIZ, "bridge", "bridge.js");
const NODE = process.execPath;
const DURACION = 12 * 60 * 60 * 1000;
const COOKIE = "wh_sesion";

fs.mkdirSync(DATOS, { recursive: true, mode: 0o700 });

/* ---------- configuración ---------- */

const CONFIG_DEFECTO = {
  panel_url: "",
  panel_token: "",
  mensaje:
    "Hola {nombre}! Hiciste una compra en nuestra página web. " +
    "Quedó registrada en nuestro sistema; dentro de poco uno de nuestros " +
    "agentes se pondrá en contacto contigo.",
  prefijo: "57",
  habilitado: true,
  color: "#1e40af",
  logo: "",
  empresa: "",
};

const leerConfig = () => {
  try {
    const guardado = JSON.parse(fs.readFileSync(ARCHIVO_CONFIG, "utf8"));
    return { ...CONFIG_DEFECTO, ...guardado };
  } catch (_) {
    return { ...CONFIG_DEFECTO };
  }
};
const guardarConfig = (config) =>
  fs.writeFileSync(ARCHIVO_CONFIG, JSON.stringify(config, null, 2), {
    mode: 0o600,
  });

let config = leerConfig();

/* ---------- sesión del panel web ---------- */

const secreto = (() => {
  try {
    return fs.readFileSync(ARCHIVO_SECRETO, "utf8").trim();
  } catch (_) {
    const valor = crypto.randomBytes(32).toString("hex");
    fs.writeFileSync(ARCHIVO_SECRETO, valor, { mode: 0o600 });
    return valor;
  }
})();

const firma = (valor) =>
  crypto.createHmac("sha256", secreto).update(valor).digest("base64url");

const crearCookie = () => {
  const expira = String(Date.now() + DURACION);
  return `${expira}.${firma(expira)}`;
};

const cookieValida = (req) => {
  const crudo = String((req.headers.cookie || "").match(
    new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`)
  )?.[1] || "");
  const [expira, sello] = crudo.split(".");
  if (!expira || !sello || Number(expira) < Date.now()) return false;
  const esperado = firma(expira);
  try {
    return crypto.timingSafeEqual(
      Buffer.from(sello),
      Buffer.from(esperado)
    );
  } catch (_) {
    return false;
  }
};

/* ---------- puente Baileys ---------- */

const estadoPuente = {
  estado: "iniciando",
  qr: "",
  qrImagen: "",
  usuario: "",
  logs: [],
};
let procesoPuente = null;
let reinicio = null;
let desvinculando = false;
const erroresRecientes = [];

const registrarError = (mensaje, pedido = null) => {
  erroresRecientes.unshift({
    fecha: new Date().toISOString(),
    pedido: String((pedido && (pedido.numero || pedido.id)) || ""),
    mensaje: String(mensaje || "").slice(0, 300),
  });
  if (erroresRecientes.length > 20) erroresRecientes.length = 20;
};

const anotar = (texto) => {
  const linea = `[${new Date().toLocaleString("es-CO")}] ${texto}`;
  estadoPuente.logs.push(linea);
  if (estadoPuente.logs.length > 120) estadoPuente.logs.splice(0, 20);
  console.log(linea);
};

// Baileys volca objetos de sesión completos al reiniciar el socket. Esas
// líneas tapaban los errores reales en el panel y en los logs del contenedor.
const ruidoBaileys = (linea) => {
  const cruda = String(linea || "");
  if (!cruda.trim()) return true;
  if (/^\s/.test(cruda)) return true;
  return /^(Closing session|_chains|registrationId|currentRatchet|ephemeralKeyPair|privKey|pubKey|lastRemoteEphemeralKey|previousCounter|rootKey|indexInfo|baseKey|baseKeyType|closed|used|created|remoteIdentityKey|signedKeyId|preKeyId|pendingPreKey|chainKey|messageKeys|},?$|}$|\]$|'[^']{16,}':)/.test(
    cruda.trim()
  );
};

const COLOR_DEFECTO = "#1e40af";

const actualizarBranding = async () => {
  const base = String(config.panel_url || "").replace(/\/+$/, "");
  if (!base) return;
  try {
    const respuesta = await fetch(`${base}/login`, {
      headers: { "User-Agent": "Conecta2WhatsApp/1.0" },
      signal: AbortSignal.timeout(15000),
    });
    if (!respuesta.ok) return;
    const html = await respuesta.text();
    const color = (html.match(/--primario:\s*(#[0-9a-fA-F]{6})/) || [])[1];
    const relativo =
      (html.match(/class="login-logo"[^>]*src="([^"]+)"/) || [])[1] || "";
    const titulo =
      (html.match(/<title>([^<]*)<\/title>/) || [])[1] || "";
    let logo = "";
    if (relativo) {
      try {
        logo = new URL(relativo, `${base}/`).href;
      } catch (_) {}
    }
    const empresa = titulo
      .replace(/\s+[—–-]\s+Conecta2.*$/i, "")
      .trim();
    config.color = color || COLOR_DEFECTO;
    config.logo = logo;
    config.empresa = empresa;
    guardarConfig(config);
    anotar(
      `Empresa del panel: ${empresa || "(sin nombre)"} · ${
        color || COLOR_DEFECTO
      }`
    );
  } catch (_) {
    anotar("No pude leer el nombre/color del panel; se usa el azul por defecto.");
  }
};

const detenerPuente = () =>
  new Promise((resolver) => {
    if (!procesoPuente) {
      resolver();
      return;
    }
    const proceso = procesoPuente;
    procesoPuente = null;
    proceso.once("exit", () => resolver());
    try {
      proceso.kill("SIGTERM");
    } catch (_) {
      resolver();
    }
    setTimeout(resolver, 3000).unref();
  });

const procesarLinea = async (linea) => {
  if (ruidoBaileys(linea)) return;
  const texto = String(linea || "").trim();
  if (!texto) return;
  let evento = null;
  try {
    evento = JSON.parse(texto);
  } catch (_) {}
  if (!evento || !evento.event) {
    anotar(texto.slice(0, 300));
    return;
  }
  if (evento.event === "qr" && evento.qr) {
    estadoPuente.estado = "qr";
    estadoPuente.qr = String(evento.qr);
    try {
      estadoPuente.qrImagen = await QRCode.toDataURL(evento.qr, {
        margin: 1,
        width: 320,
      });
    } catch (_) {
      estadoPuente.qrImagen = "";
    }
    anotar("QR listo para escanear.");
    return;
  }
  if (evento.event === "connected") {
    estadoPuente.estado = "conectado";
    estadoPuente.qr = "";
    estadoPuente.qrImagen = "";
    estadoPuente.usuario =
      (evento.user && (evento.user.name || evento.user.id)) || "";
    anotar(`WhatsApp conectado${estadoPuente.usuario ? ": " + estadoPuente.usuario : ""}.`);
    return;
  }
  if (evento.event === "disconnected") {
    estadoPuente.estado = "desconectado";
    anotar("WhatsApp desconectado; reintentando.");
    return;
  }
  if (evento.event === "error") {
    estadoPuente.estado = "desconectado";
    anotar(`Error de WhatsApp: ${evento.error || "desconocido"}`);
    return;
  }
};

const iniciarPuente = async () => {
  if (reinicio) {
    clearTimeout(reinicio);
    reinicio = null;
  }
  await detenerPuente();
  estadoPuente.estado = "iniciando";
  estadoPuente.qr = "";
  estadoPuente.qrImagen = "";
  fs.mkdirSync(SESION_WHATSAPP, { recursive: true, mode: 0o700 });
  const proceso = spawn(
    NODE,
    [
      BRIDGE,
      "--port",
      String(PUERTO_PUENTE),
      "--session",
      SESION_WHATSAPP,
      "--mode",
      "bot",
      "--pair-json",
    ],
    {
      cwd: RAIZ,
      env: { ...process.env, HOME: DATOS, WHATSAPP_MODE: "bot" },
      stdio: ["ignore", "pipe", "pipe"],
    }
  );
  procesoPuente = proceso;
  let resto = "";
  proceso.stdout.on("data", (trozo) => {
    resto += trozo.toString();
    const lineas = resto.split("\n");
    resto = lineas.pop() || "";
    lineas.forEach((linea) => procesarLinea(linea));
  });
  proceso.stderr.on("data", (trozo) => {
    const lineas = trozo.toString().split(/\r?\n/);
    for (const linea of lineas) {
      if (ruidoBaileys(linea)) continue;
      anotar(String(linea).trim().slice(0, 300));
    }
  });
  proceso.once("exit", () => {
    if (procesoPuente === proceso) procesoPuente = null;
    estadoPuente.estado = "desconectado";
    if (!desvinculando) {
      reinicio = setTimeout(iniciarPuente, 5000);
      reinicio.unref();
    }
  });
};

const enviarPorPuente = async (chatId, mensaje) => {
  const respuesta = await fetch(`http://127.0.0.1:${PUERTO_PUENTE}/send`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chatId, message: mensaje }),
    signal: AbortSignal.timeout(30000),
  });
  const datos = await respuesta.json().catch(() => ({}));
  if (!respuesta.ok || !datos.success) {
    throw new Error(datos.error || `Error ${respuesta.status}`);
  }
  return datos;
};

const desvincular = async () => {
  desvinculando = true;
  await detenerPuente();
  try {
    fs.rmSync(path.join(DATOS, "whatsapp"), { recursive: true, force: true });
  } catch (_) {}
  desvinculando = false;
  await iniciarPuente();
};

/* ---------- pedidos del panel ---------- */

const normalizarTelefono = (telefono) => {
  let digitos = String(telefono || "").replace(/\D/g, "");
  if (!digitos) return "";
  if (digitos.length === 10) digitos = String(config.prefijo || "57") + digitos;
  if (digitos.startsWith("0")) digitos = digitos.replace(/^0+/, "");
  return digitos;
};

const mensajePara = (pedido) => {
  const nombre = String(
    pedido.cliente_nombre || pedido.nombre || "cliente"
  );
  const plantilla =
    String(pedido.mensaje || "").trim() || String(config.mensaje || "");
  return plantilla
    .split("{nombre}")
    .join(nombre)
    .split("{numero}")
    .join(String(pedido.numero || ""));
};

const marcarPanel = async (id, estado, error = "") => {
  const base = String(config.panel_url || "").replace(/\/+$/, "");
  if (!base) return;
  try {
    await fetch(`${base}/api/web/whatsapp-estado`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.panel_token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ id, estado, error }),
      signal: AbortSignal.timeout(15000),
    });
  } catch (_) {}
};

let sincronizando = false;
const ultimoChequeo = { fecha: null, motivo: "todavía no corre" };
const anotarChequeo = (motivo) => {
  ultimoChequeo.fecha = new Date().toISOString();
  ultimoChequeo.motivo = motivo;
};

const sincronizarPedidos = async () => {
  if (sincronizando) {
    anotarChequeo("ya hay una sincronización en curso");
    return;
  }
  if (!config.habilitado) {
    anotarChequeo("envío automático desactivado");
    return;
  }
  if (!config.panel_url) {
    anotarChequeo("falta la URL del panel");
    return;
  }
  if (!config.panel_token) {
    anotarChequeo("falta el token del panel");
    return;
  }
  if (estadoPuente.estado !== "conectado") {
    anotarChequeo(`WhatsApp ${estadoPuente.estado}`);
    return;
  }
  sincronizando = true;
  try {
    const base = String(config.panel_url).replace(/\/+$/, "");
    const respuesta = await fetch(
      `${base}/api/web/whatsapp-pendientes`,
      {
        headers: {
          Authorization: `Bearer ${config.panel_token}`,
          Accept: "application/json",
        },
        signal: AbortSignal.timeout(20000),
      }
    );
    if (respuesta.status === 404) {
      anotarChequeo("HTTP 404: falta el endpoint en el panel");
      anotar("El panel aún no tiene el endpoint de pedidos WhatsApp.");
      return;
    }
    if (!respuesta.ok) {
      anotarChequeo(`HTTP ${respuesta.status}`);
      anotar(`No pude leer pedidos web: HTTP ${respuesta.status}`);
      return;
    }
    const datos = await respuesta.json().catch(() => ({}));
    const pedidos = Array.isArray(datos.pedidos) ? datos.pedidos : [];
    anotarChequeo(`ok: ${pedidos.length} pedido(s)`);
    for (const pedido of pedidos.slice(0, 10)) {
      const telefono = normalizarTelefono(
        pedido.web_telefono || pedido.telefono
      );
      if (!telefono) {
        await marcarPanel(pedido.id, "error", "Teléfono vacío o inválido");
        continue;
      }
      try {
        await enviarPorPuente(
          `${telefono}@s.whatsapp.net`,
          mensajePara(pedido)
        );
        await marcarPanel(pedido.id, "enviado");
        anotar(`Mensaje enviado a ${
          pedido.cliente_nombre || pedido.nombre || pedido.numero
        }.`);
      } catch (e) {
        const detalle = String(e.message || e).slice(0, 300);
        await marcarPanel(pedido.id, "error", detalle);
        registrarError(detalle, pedido);
        anotar(`Error enviando ${pedido.numero || pedido.id}: ${detalle}`);
      }
    }
  } catch (e) {
    const detalle = String(e.message || e).slice(0, 300);
    anotarChequeo(`error: ${detalle}`);
    registrarError(`No pude consultar pedidos web: ${detalle}`);
    anotar(`No pude consultar pedidos web: ${detalle}`);
  } finally {
    sincronizando = false;
  }
};

setInterval(() => sincronizarPedidos().catch(() => {}), 30000).unref();

/* ---------- app web ---------- */

const app = express();
app.use(express.json({ limit: "200kb" }));
app.use(express.urlencoded({ extended: false }));
app.use(express.static(path.join(RAIZ, "public")));

const protegido = (req, res, next) => {
  if (cookieValida(req)) return next();
  if (String(req.path).startsWith("/api/")) {
    res.status(401).json({ error: "sesion" });
    return;
  }
  res.redirect("/login");
};

app.get("/login", (req, res) => {
  res.sendFile(path.join(RAIZ, "public", "login.html"));
});

app.post("/login", (req, res) => {
  const clave = String((req.body && req.body.clave) || "");
  let ok = false;
  try {
    ok = crypto.timingSafeEqual(
      Buffer.from(clave.padEnd(64).slice(0, 64)),
      Buffer.from(CLAVE.padEnd(64).slice(0, 64))
    );
  } catch (_) {}
  if (!ok) {
    res.redirect("/login?error=1");
    return;
  }
  const seguro =
    String(req.headers["x-forwarded-proto"] || "").includes("https");
  res.setHeader(
    "Set-Cookie",
    `${COOKIE}=${crearCookie()}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${
      DURACION / 1000
    }${seguro ? "; Secure" : ""}`
  );
  res.redirect("/");
});

app.get("/logout", (req, res) => {
  res.setHeader(
    "Set-Cookie",
    `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`
  );
  res.redirect("/login");
});

app.get("/", protegido, (req, res) => {
  res.sendFile(path.join(RAIZ, "public", "index.html"));
});

app.get("/api/estado", protegido, (req, res) => {
  res.json({
    estado: estadoPuente.estado,
    qr: estadoPuente.qrImagen,
    usuario: estadoPuente.usuario,
    logs: estadoPuente.logs.slice(-30),
    errores: erroresRecientes,
    ultimo_chequeo: ultimoChequeo,
    config: {
      panel_url: config.panel_url,
      mensaje: config.mensaje,
      prefijo: config.prefijo,
      habilitado: config.habilitado,
      tiene_token: Boolean(config.panel_token),
      color: config.color || COLOR_DEFECTO,
      logo: config.logo || "",
      empresa: config.empresa || "",
    },
  });
});

app.get("/health", (req, res) => {
  res.type("text/plain").send("ok");
});

app.get("/api/diagnostico", protegido, async (req, res) => {
  const base = String(config.panel_url || "").replace(/\/+$/, "");
  if (!base || !config.panel_token) {
    res.status(400).json({
      error: "Falta la URL del panel o el token.",
      estado: estadoPuente.estado,
    });
    return;
  }
  const leer = async (ruta) => {
    try {
      const respuesta = await fetch(`${base}${ruta}`, {
        headers: {
          Authorization: `Bearer ${config.panel_token}`,
          Accept: "application/json",
        },
        signal: AbortSignal.timeout(20000),
      });
      const datos = await respuesta.json().catch(() => ({}));
      return { status: respuesta.status, datos };
    } catch (e) {
      return { status: 0, error: String(e.message || e) };
    }
  };
  const [pendientes, errores] = await Promise.all([
    leer("/api/web/whatsapp-pendientes"),
    leer("/api/web/whatsapp-errores"),
  ]);
  res.json({
    estado: estadoPuente.estado,
    panel_url: base,
    tiene_token: Boolean(config.panel_token),
    ultimo_chequeo: ultimoChequeo,
    pendientes,
    errores,
  });
});

app.get("/api/branding", (req, res) => {
  res.json({
    color: config.color || COLOR_DEFECTO,
    logo: config.logo || "",
    empresa: config.empresa || "",
  });
});

app.post("/api/config", protegido, async (req, res) => {
  const cuerpo = req.body || {};
  if (typeof cuerpo.panel_url === "string") {
    try {
      const url = new URL(cuerpo.panel_url.trim());
      if (!["http:", "https:"].includes(url.protocol)) throw new Error();
      config.panel_url = url.href.replace(/\/+$/, "");
    } catch (_) {
      res.status(400).json({ error: "URL del panel inválida." });
      return;
    }
  }
  if (typeof cuerpo.panel_token === "string" && cuerpo.panel_token.trim()) {
    config.panel_token = cuerpo.panel_token.trim();
  }
  if (typeof cuerpo.mensaje === "string") {
    config.mensaje = cuerpo.mensaje.trim().slice(0, 1000);
  }
  if (typeof cuerpo.prefijo === "string") {
    config.prefijo = cuerpo.prefijo.replace(/\D/g, "").slice(0, 4) || "57";
  }
  if (typeof cuerpo.habilitado !== "undefined") {
    config.habilitado =
      cuerpo.habilitado === true ||
      cuerpo.habilitado === "1" ||
      cuerpo.habilitado === "true";
  }
  await actualizarBranding();
  guardarConfig(config);
  sincronizarPedidos().catch(() => {});
  res.json({ ok: true });
});

app.post("/api/desvincular", protegido, async (req, res) => {
  await desvincular();
  res.json({ ok: true });
});

app.post("/api/reiniciar", protegido, async (req, res) => {
  await iniciarPuente();
  res.json({ ok: true });
});

app.post("/api/probar", protegido, async (req, res) => {
  const telefono = normalizarTelefono((req.body || {}).telefono);
  if (!telefono) {
    res.status(400).json({ error: "Escribe un teléfono." });
    return;
  }
  if (estadoPuente.estado !== "conectado") {
    res.status(503).json({ error: "WhatsApp no está conectado." });
    return;
  }
  const texto =
    String((req.body || {}).mensaje || "").trim() ||
    mensajePara({ nombre: "cliente", numero: "prueba" });
  try {
    await enviarPorPuente(`${telefono}@s.whatsapp.net`, texto);
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: String(e.message || e) });
  }
});

app.post("/api/sincronizar", protegido, async (req, res) => {
  await sincronizarPedidos().catch(() => {});
  res.json({ ok: true });
});

app.post("/api/reintentar-errores", protegido, async (req, res) => {
  const base = String(config.panel_url || "").replace(/\/+$/, "");
  if (!base || !config.panel_token) {
    res.status(400).json({ error: "Falta la URL del panel o el token." });
    return;
  }
  try {
    const respuesta = await fetch(`${base}/api/web/whatsapp-errores`, {
      headers: {
        Authorization: `Bearer ${config.panel_token}`,
        Accept: "application/json",
      },
      signal: AbortSignal.timeout(20000),
    });
    const datos = await respuesta.json().catch(() => ({}));
    const pedidos = Array.isArray(datos.pedidos) ? datos.pedidos : [];
    let reiniciados = 0;
    for (const pedido of pedidos) {
      const reinicio = await fetch(`${base}/api/web/whatsapp-estado`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${config.panel_token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ id: pedido.id, estado: "pendiente" }),
        signal: AbortSignal.timeout(15000),
      });
      if (reinicio.ok) reiniciados += 1;
    }
    await sincronizarPedidos().catch(() => {});
    res.json({ ok: true, reiniciados });
  } catch (e) {
    res.status(500).json({ error: String(e.message || e) });
  }
});

iniciarPuente().catch((e) => anotar(`No pude iniciar el puente: ${e.message}`));
if (config.panel_url) actualizarBranding().catch(() => {});

const servidor = http.createServer(app);
servidor.listen(PUERTO, "0.0.0.0", () => {
  console.log(`Conecta2 WhatsApp en http://localhost:${PUERTO}`);
  if (CLAVE === "cambiar123") {
    console.log("AVISO: define WH_PASSWORD para cambiar la clave del panel.");
  }
});

const cerrar = () => {
  try {
    if (procesoPuente) procesoPuente.kill("SIGTERM");
  } catch (_) {}
  servidor.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 5000).unref();
};
process.on("SIGTERM", cerrar);
process.on("SIGINT", cerrar);
