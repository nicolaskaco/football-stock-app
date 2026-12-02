import React, { useState } from 'react';
import { database } from '../utils/database';
import { useMountEffect } from '../hooks/useMountEffect';

// Envuelve una ruta pública (/jugador, /formulario) y la muestra solo si su toggle de
// app_settings está prendido (Configuración → Accesos públicos). Es solo la cara visible:
// la base y las Edge Functions también rechazan los envíos con el toggle apagado.
export const PublicFeatureGate = ({ featureKey, children }) => {
  const [estado, setEstado] = useState('cargando'); // 'cargando' | 'habilitado' | 'deshabilitado'

  useMountEffect(() => {
    database.getPublicFeature(featureKey)
      .then((enabled) => setEstado(enabled ? 'habilitado' : 'deshabilitado'))
      .catch(() => setEstado('deshabilitado'));
  });

  if (estado === 'habilitado') return children;

  return (
    <div className="min-h-screen bg-black flex flex-col items-center justify-center px-4">
      {estado === 'cargando' ? (
        <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-yellow-400" />
      ) : (
        <div className="bg-gray-900 rounded-xl border border-gray-700 p-8 max-w-md w-full text-center">
          <h2 className="text-xl font-bold text-yellow-400 mb-2">Formulario no disponible</h2>
          <p className="text-gray-400 text-sm">
            Este formulario no está habilitado en este momento. Si necesitás completarlo, contactá al club.
          </p>
        </div>
      )}
    </div>
  );
};
