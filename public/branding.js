"use strict";

fetch("/api/branding")
  .then((r) => r.json())
  .then((datos) => {
    if (datos.color) {
      document.documentElement.style.setProperty("--rosa", datos.color);
    }
    var nombre = document.getElementById("brand-name");
    if (nombre && datos.empresa) nombre.textContent = datos.empresa;
    var logo = document.getElementById("brand-logo");
    if (logo && datos.logo) {
      logo.src = datos.logo;
      logo.hidden = false;
    }
  })
  .catch(function () {});
