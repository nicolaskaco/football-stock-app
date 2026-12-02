import React, { useState } from 'react';
import { TrendingUp } from 'lucide-react';
import { database } from '../utils/database';
import { useMountEffect } from '../hooks/useMountEffect';
import { calcularTendencia, inicioHistorial } from '../utils/spendingTrends';

export const SpendingTrendsWidget = ({ players }) => {
  const [history, setHistory] = useState(null);
  const [error, setError] = useState(false);

  useMountEffect(() => {
    database.getSpendingHistory(inicioHistorial(new Date()))
      .then(setHistory)
      .catch(err => {
        console.error('Error fetching history:', err);
        setError(true);
        setHistory([]);
      });
  });

  if (history === null) {
    return (
      <div className="bg-white dark:bg-gray-800 rounded-lg shadow p-6">
        <div className="animate-pulse">
          <div className="h-4 bg-gray-200 dark:bg-gray-700 rounded w-1/2 mb-4"></div>
          <div className="space-y-3">
            {[1, 2, 3, 4, 5, 6].map(i => (
              <div key={i} className="h-8 bg-gray-200 dark:bg-gray-700 rounded"></div>
            ))}
          </div>
        </div>
      </div>
    );
  }

  const trends = calcularTendencia(players, history);
  const maxValue = Math.max(...trends.map(t => t.total), 1);

  return (
    <div className="bg-white dark:bg-gray-800 dark:text-gray-100 rounded-lg shadow p-6">
      <div className="flex items-center gap-2 mb-4">
        <TrendingUp className="w-6 h-6 text-green-600" />
        <h3 className="text-lg font-bold">Tendencia de Gastos (Últimos 6 Meses)</h3>
      </div>

      {error && (
        <p className="text-xs text-amber-600 dark:text-amber-400 mb-3">
          No se pudo cargar el historial: los meses anteriores muestran los valores actuales.
        </p>
      )}

      <div className="space-y-3">
        {trends.map(trend => (
          <div key={trend.month}>
            <div className="flex justify-between text-sm mb-1">
              <span className="font-medium">{trend.month}</span>
              <span className="text-gray-600 dark:text-gray-300">${trend.total.toLocaleString('es-UY')}</span>
            </div>
            <div className="flex gap-1 h-8">
              {trend.viaticos > 0 && (
                <div
                  className="bg-gray-900 dark:bg-gray-300 rounded relative group cursor-pointer"
                  style={{ width: `${(trend.viaticos / maxValue) * 100}%` }}
                >
                  <div className="absolute bottom-full mb-2 left-1/2 transform -translate-x-1/2 bg-gray-800 text-white text-xs rounded py-1 px-2 opacity-0 group-hover:opacity-100 transition-opacity whitespace-nowrap">
                    Viáticos: ${trend.viaticos.toLocaleString('es-UY')}
                  </div>
                </div>
              )}
              {trend.complementos > 0 && (
                <div
                  className="bg-yellow-500 rounded relative group cursor-pointer"
                  style={{ width: `${(trend.complementos / maxValue) * 100}%` }}
                >
                  <div className="absolute bottom-full mb-2 left-1/2 transform -translate-x-1/2 bg-gray-800 text-white text-xs rounded py-1 px-2 opacity-0 group-hover:opacity-100 transition-opacity whitespace-nowrap">
                    Complementos: ${trend.complementos.toLocaleString('es-UY')}
                  </div>
                </div>
              )}
              {trend.total === 0 && (
                <div className="w-full bg-gray-100 dark:bg-gray-700 rounded flex items-center justify-center text-xs text-gray-400">
                  Sin gastos
                </div>
              )}
            </div>
          </div>
        ))}
      </div>

      <div className="mt-4 pt-4 border-t dark:border-gray-700 flex gap-4 text-sm">
        <div className="flex items-center gap-2">
          <div className="w-3 h-3 bg-gray-800 dark:bg-gray-300 rounded"></div>
          <span>Viáticos</span>
        </div>
        <div className="flex items-center gap-2">
          <div className="w-3 h-3 bg-yellow-500 rounded"></div>
          <span>Complementos</span>
        </div>
      </div>
    </div>
  );
};
