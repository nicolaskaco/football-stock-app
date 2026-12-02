import React, { useState } from 'react';
import { Package } from 'lucide-react';
import logo from '../logo.jpeg';
import { useToast } from '../context/ToastContext';
import { database } from '../utils/database';
import { useMountEffect } from '../hooks/useMountEffect';

export const LoginView = ({ onLogin, onForgotPassword }) => {
  const { showToast } = useToast();
  const [isAdmin, setIsAdmin] = useState(true);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  // Login de funcionarios: se muestra solo con app_settings.login_funcionarios_enabled
  // (Configuración → Accesos públicos). Mientras se consulta queda oculto.
  const [funcionariosHabilitado, setFuncionariosHabilitado] = useState(false);

  const modoAdmin = isAdmin || !funcionariosHabilitado;

  useMountEffect(() => {
    database.getPublicFeature('login_funcionarios_enabled')
      .then(setFuncionariosHabilitado)
      .catch(() => setFuncionariosHabilitado(false));
  });

  const handleSubmit = async (e) => {
    e.preventDefault();
    setLoading(true);
    try {
      await onLogin(email, password, modoAdmin);
    } catch (error) {
      showToast(error.message, 'error');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-yellow-600 to-gray-800 p-4">
      <div className="bg-white rounded-lg shadow-2xl p-8 w-full max-w-md">
        <div className="text-center mb-8">
          <img
            src={logo}
            alt="Ropa CAP logo"
            className="w-8 h-8 object-contain"
          />
          <h1 className="text-3xl font-bold text-gray-800">Club Atlético Peñarol</h1>
          <p className="text-gray-600">Aplicación para administrar la Ropa</p>
        </div>

        {funcionariosHabilitado && (
        <div className="flex gap-2 mb-6">
          <button 
            onClick={() => setIsAdmin(true)} 
            className={`flex-1 py-2 rounded-lg font-medium transition ${
              modoAdmin ? 'bg-black text-yellow-400' : 'bg-gray-100 text-gray-600'
            }`}
          >
            Administrador
          </button>
          <button 
            onClick={() => setIsAdmin(false)} 
            className={`flex-1 py-2 rounded-lg font-medium transition ${
              !modoAdmin ? 'bg-black text-yellow-400' : 'bg-gray-100 text-gray-600'
            }`}
          >
            Funcionario
          </button>
        </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-2">
              {modoAdmin ? 'Email' : 'Cédula o Pasaporte'}
            </label>
            <input 
              type={modoAdmin ? 'email' : 'text'}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
              disabled={loading}
              className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500"
              placeholder={modoAdmin ? 'admin@test.com' : 'Ingrese su cédula o pasaporte'}
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-2">
              {modoAdmin ? 'Contraseña' : 'Número de Funcionario'}
            </label>
            <input 
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
              disabled={loading}
              className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500"
              placeholder={modoAdmin ? 'Ingrese contraseña' : 'Ingrese número de Funcionario'}
            />
          </div>
          <button 
            type="submit"
            disabled={loading}
            className="w-full bg-black text-yellow-400 py-3 rounded-lg font-medium hover:bg-gray-800 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {loading ? 'Iniciando sesión...' : 'Ingresar'}
          </button>
        </form>

        {modoAdmin && (
          <div className="mt-4 text-center">
            <button
              onClick={onForgotPassword}
              className="text-sm text-yellow-600 hover:text-yellow-700"
            >
              Olvidó contraseña?
            </button>
          </div>
        )}
      </div>
    </div>
  );
};