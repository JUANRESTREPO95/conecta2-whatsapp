"use strict";

const $ = (id) => document.getElementById(id);
const estadoTexto = $("estado-texto");
const estadoPill = $("estado-pill");
const qrCaja = $("qr-caja");
const qrImagen = $("qr-imagen");
const logs = $("logs");
const guardado = $("guardado");
const probarEstado = $("probar-estado");

const api = async (ruta, opciones = {}) => {
  const respuesta = await fetch(ruta, {
    redirect: "manual",
    ...opciones,
  });
  if (respuesta.status === 401) {
    window.location.href = "/login";
    throw new Error("sesion");
  }
  return respuesta;
};

const pintarEstado = (datos) => {
  const mapa = {
    conectado: ["Conectado", "conectado", "WhatsApp conectado"],
    qr: ["Esperando escaneo", "qr", "Escanea el QR para vincular WhatsApp"],
    iniciando: ["Iniciando…", "", "Iniciando el puente de WhatsApp"],
    desconectado: ["Desconectado", "desconectado", "El puente está desconectado"],
  };
  const [texto, clase, detalle] = mapa[datos.estado] || ["—", "", datos.estado];
  if (estadoTexto) {
    estadoTexto.textContent = datos.usuario
      ? `${detalle} — ${datos.usuario}`
      : detalle;
  }
  if (estadoPill) {
    estadoPill.textContent = texto;
    estadoPill.className = `pill ${clase}`;
  }
  if (qrCaja && qrImagen) {
    if (datos.qr) {
      qrCaja.hidden = false;
      qrImagen.src = datos.qr;
    } else {
      qrCaja.hidden = true;
    }
  }
  if (logs) {
    const lineas = [...(datos.logs || [])];
    if ((datos.errores || []).length) {
      lineas.push("", "Errores recientes:");
      for (const error of datos.errores) {
        const hora = new Date(error.fecha).toLocaleString("es-CO");
        lineas.push(
          `${hora} · ${error.pedido || "prueba"} · ${error.mensaje}`
        );
      }
    }
    logs.textContent = lineas.join("\n");
  }
};

const aplicarMarca = (cfg) => {
  if (cfg.color) {
    document.documentElement.style.setProperty("--rosa", cfg.color);
  }
  const nombre = document.getElementById("brand-name");
  if (nombre && cfg.empresa) nombre.textContent = cfg.empresa;
  const logo = document.getElementById("brand-logo");
  if (logo) {
    if (cfg.logo) {
      logo.src = cfg.logo;
      logo.hidden = false;
    } else {
      logo.hidden = true;
    }
  }
};

const cargarConfig = (datos) => {
  const cfg = datos.config || {};
  aplicarMarca(cfg);
  $("panel-url").value = cfg.panel_url || "";
  $("mensaje").value = cfg.mensaje || "";
  $("prefijo").value = cfg.prefijo || "57";
  $("habilitado").checked = Boolean(cfg.habilitado);
  const ayuda = $("token-ayuda");
  if (ayuda) {
    ayuda.textContent = cfg.tiene_token
      ? "Ya hay un token guardado. Deja el campo vacío para conservarlo."
      : "Pega aquí el token del agente de Conecta2.";
  }
};

const actualizar = async () => {
  try {
    const respuesta = await api("/api/estado");
    const datos = await respuesta.json();
    pintarEstado(datos);
    return datos;
  } catch (_) {
    return null;
  }
};

let primera = true;
const bucle = async () => {
  const datos = await actualizar();
  if (datos && primera) {
    cargarConfig(datos);
    primera = false;
  }
  setTimeout(bucle, 4000);
};

$("config-form").addEventListener("submit", async (evento) => {
  evento.preventDefault();
  const boton = evento.target.querySelector('button[type="submit"]');
  if (boton) boton.disabled = true;
  if (guardado) guardado.textContent = "Guardando…";
  try {
    const respuesta = await api("/api/config", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        panel_url: $("panel-url").value,
        panel_token: $("panel-token").value,
        mensaje: $("mensaje").value,
        prefijo: $("prefijo").value,
        habilitado: $("habilitado").checked,
      }),
    });
    const datos = await respuesta.json().catch(() => ({}));
    if (!respuesta.ok || !datos.ok) {
      throw new Error(datos.error || "No se pudo guardar.");
    }
    $("panel-token").value = "";
    if (guardado) guardado.textContent = "Guardado.";
    const actual = await actualizar();
    if (actual) cargarConfig(actual);
  } catch (e) {
    if (guardado) guardado.textContent = String(e.message || e);
  } finally {
    if (boton) boton.disabled = false;
  }
});

$("sincronizar").addEventListener("click", async () => {
  const boton = $("sincronizar");
  boton.disabled = true;
  try {
    await api("/api/sincronizar", { method: "POST" });
    if (guardado) guardado.textContent = "Sincronización solicitada.";
  } finally {
    boton.disabled = false;
  }
});

$("reintentar-errores").addEventListener("click", async () => {
  const boton = $("reintentar-errores");
  boton.disabled = true;
  if (guardado) guardado.textContent = "Reintentando avisos…";
  try {
    const respuesta = await api("/api/reintentar-errores", {
      method: "POST",
    });
    const datos = await respuesta.json().catch(() => ({}));
    if (!respuesta.ok || !datos.ok) {
      throw new Error(datos.error || "No se pudo reintentar.");
    }
    if (guardado) {
      guardado.textContent =
        `${datos.reiniciados || 0} aviso(s) puestos en cola otra vez.`;
    }
  } catch (e) {
    if (guardado) guardado.textContent = String(e.message || e);
  } finally {
    boton.disabled = false;
  }
});

$("probar").addEventListener("click", async () => {
  const boton = $("probar");
  const telefono = $("probar-telefono").value.trim();
  if (!telefono) {
    if (probarEstado) probarEstado.textContent = "Escribe un teléfono.";
    return;
  }
  boton.disabled = true;
  if (probarEstado) probarEstado.textContent = "Enviando…";
  try {
    const respuesta = await api("/api/probar", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ telefono }),
    });
    const datos = await respuesta.json().catch(() => ({}));
    if (!respuesta.ok || !datos.ok) throw new Error(datos.error || "No se pudo enviar.");
    if (probarEstado) probarEstado.textContent = "Mensaje enviado.";
  } catch (e) {
    if (probarEstado) probarEstado.textContent = String(e.message || e);
  } finally {
    boton.disabled = false;
  }
});

$("reiniciar").addEventListener("click", async () => {
  if (!window.confirm("¿Reiniciar la conexión de WhatsApp?")) return;
  await api("/api/reiniciar", { method: "POST" });
  actualizar();
});

$("desvincular").addEventListener("click", async () => {
  if (!window.confirm(
    "¿Desvincular WhatsApp? Tendrás que escanear un QR nuevo."
  )) return;
  await api("/api/desvincular", { method: "POST" });
  actualizar();
});

bucle();
