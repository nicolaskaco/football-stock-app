import { supabase } from '../supabaseClient';
import { CHANGE_REQUEST_STATUS, CUENTA_VIATICO_FIELDS } from './constants';
import { parseDOB, formatDate, fechaPartidoDefaultEnJornada } from './dateUtils';
import { armarPartidosJornada } from './jornadas';
import { PLAYER_PHOTO_URL_VIGENCIA_S } from './playerPhotos';

// Player fields whose changes are written to player_history
const TRACKED_PLAYER_FIELDS = ['contrato', 'viatico', 'complemento', 'vianda', 'casita', ...CUENTA_VIATICO_FIELDS];

// Builds player_history rows for the tracked fields that changed between oldRow and newFields.
// Fields absent from newFields are skipped (partial updates should not create false history entries).
const buildHistoryRecords = (playerId, oldRow, newFields, changedBy, fields = TRACKED_PLAYER_FIELDS) =>
  fields
    .filter(field => field in newFields && oldRow[field] !== newFields[field])
    .map(field => ({
      player_id: playerId,
      field_name: field,
      old_value: oldRow[field] != null ? String(oldRow[field]) : null,
      new_value: newFields[field] != null ? String(newFields[field]) : null,
      changed_by: changedBy || 'Unknown',
    }));

export const database = {
  // EMPLOYEES
  async getEmployees() {
    const { data, error } = await supabase
      .from('employees')
      .select('*')
      .order('name', { ascending: true });
    
    if (error) throw error;
    return data;
  },

  async addEmployee(employee) {
    const { data, error } = await supabase
      .from('employees')
      .insert([employee])
      .select();
    
    if (error) throw error;
    return data[0];
  },

  async updateEmployee(id, employee) {
    const { data, error } = await supabase
      .from('employees')
      .update(employee)
      .eq('id', id)
      .select();
    
    if (error) throw error;
    return data[0];
  },

  async deleteEmployee(id) {
    const { error } = await supabase
      .from('employees')
      .delete()
      .eq('id', id);
    
    if (error) throw error;
  },

  // INVENTORY
  async getInventory() {
    const { data, error } = await supabase
      .from('inventory')
      .select('*')
      .order('created_at', { ascending: false });
    
    if (error) throw error;
    return data;
  },

  async getEmployeeInventory(employeeId) {
    const { data, error } = await supabase
      .from('distributions')
      .select(`
        item_id,
        inventory:item_id (
          id,
          name,
          category,
          size,
          quantity,
          min_stock,
          created_at
        )
      `)
      .eq('employee_id', employeeId);
    
    if (error) throw error;
    
    // Extract unique inventory items (avoid duplicates if employee has multiple distributions of same item)
    const inventoryMap = new Map();
    data.forEach(dist => {
      if (dist.inventory && !inventoryMap.has(dist.inventory.id)) {
        inventoryMap.set(dist.inventory.id, dist.inventory);
      }
    });
    
    return Array.from(inventoryMap.values());
  },

  async addInventoryItem(item) {
    const { data, error } = await supabase
      .from('inventory')
      .insert([item])
      .select();
    
    if (error) throw error;
    return data[0];
  },

  async updateInventoryItem(id, item) {
    const { data, error } = await supabase
      .from('inventory')
      .update(item)
      .eq('id', id)
      .select();
    
    if (error) throw error;
    return data[0];
  },

  async deleteInventoryItem(id) {
    // First, check if this item has any distributions
    const { data: distributions, error: checkError } = await supabase
      .from('distributions')
      .select('id')
      .eq('item_id', id)
      .limit(1);
    
    if (checkError) throw checkError;
    
    if (distributions && distributions.length > 0) {
      throw new Error('No se puede eliminar este artículo porque tiene distribuciones asociadas. Elimine primero las distribuciones.');
    }
    
    // If no distributions, proceed with deletion
    const { error } = await supabase
      .from('inventory')
      .delete()
      .eq('id', id);
    
    if (error) throw error;
  },

  // DISTRIBUTIONS
  async getDistributions() {
    const { data, error } = await supabase
      .from('distributions')
      .select('*')
      .order('created_at', { ascending: false });
    
    if (error) throw error;
    return data;
  },

  // Add these new functions for employee view
  async getEmployeeDistributions(employeeId) {
    const { data, error } = await supabase
      .from('distributions')
      .select('*')
      .eq('employee_id', employeeId)
      .order('created_at', { ascending: false });
    
    if (error) throw error;
    return data;
  },

  async addDistribution(distribution) {
    const { data, error } = await supabase
      .from('distributions')
      .insert([distribution])
      .select();
    
    if (error) throw error;
    return data[0];
  },

  async updateDistribution(id, distribution) {
    const { data, error } = await supabase
      .from('distributions')
      .update(distribution)
      .eq('id', id)
      .select();
    
    if (error) throw error;
    return data[0];
  },

  // PLAYERS (NEW)
  async getPlayers() {
    const { data, error } = await supabase
      .from('players')
      .select('*')
      .eq('hide_player', false)
      .order('name', { ascending: true });
    
    if (error) throw error;
    return data;
  },

  async addPlayer(player) {
    const { data, error } = await supabase
      .from('players')
      .insert([player])
      .select();
    
    if (error) throw error;
    return data[0];
  },

  async updatePlayer(id, playerData, currentUserEmail) {
    // La ficha médica solo se escribe con saveFichaMedicaHasta (o el chequeo automático nocturno),
    // y la foto con uploadPlayerPhoto / removePlayerPhoto. Se sacan del payload para que guardar un
    // jugador abierto desde antes no pise la fecha ni la foto nuevas.
    // eslint-disable-next-line no-unused-vars
    const { ficha_medica_hasta, ficha_medica_chequeada_at, foto_path, ...player } = playerData;

    // First, get the old player data
    const { data: oldPlayer, error: fetchError } = await supabase
      .from('players')
      .select('*')
      .eq('id', id)
      .single();

    if (fetchError) throw fetchError;

    // Track which fields changed
    const historyRecords = buildHistoryRecords(id, oldPlayer, player, currentUserEmail);

    // Update the player
    const { data, error } = await supabase
      .from('players')
      .update(player)
      .eq('id', id)
      .select();
    
    if (error) throw error;

    // Insert history records if any changes
    if (historyRecords.length > 0) {
      const { error: historyError } = await supabase
        .from('player_history')
        .insert(historyRecords);
      
      if (historyError) console.error('Error saving history:', historyError);
    }

    return data[0];
  },

  async deletePlayer(id) {
    const { error } = await supabase
      .from('players')
      .delete()
      .eq('id', id);
    
    if (error) throw error;
  },

  // FINANZAS (rol de solo lectura: solo accede vía RPC con columnas limitadas)
  async getPlayersFinanzas() {
    const { data, error } = await supabase.rpc('get_players_finanzas');

    if (error) throw error;
    return data || [];
  },

  async getPlayerHistoryFinanzas(playerId) {
    const { data, error } = await supabase.rpc('get_player_history_finanzas', { p_player_id: playerId });

    if (error) throw error;
    return data || [];
  },

  // PLAYER HISTORY
  async getPlayerHistory(playerId) {
    const { data, error } = await supabase
      .from('player_history')
      .select('*')
      .eq('player_id', playerId)
      .order('changed_at', { ascending: false });
    
    if (error) throw error;
    return data;
  },

  // Cambios de viático/complemento/contrato posteriores a `desde` (Tendencia de Gastos).
  // Pagina para no cortar en el límite de 1000 filas de PostgREST.
  async getSpendingHistory(desde) {
    const PAGE = 1000;
    const rows = [];
    for (let from = 0; ; from += PAGE) {
      const { data, error } = await supabase
        .from('player_history')
        .select('player_id, field_name, old_value, new_value, changed_at')
        .in('field_name', ['viatico', 'complemento', 'contrato'])
        .gt('changed_at', desde.toISOString())
        .order('changed_at', { ascending: true })
        .range(from, from + PAGE - 1);

      if (error) throw error;
      rows.push(...data);
      if (data.length < PAGE) return rows;
    }
  },

  async addPlayerHistory(historyRecord) {
    const { data, error } = await supabase
      .from('player_history')
      .insert([historyRecord])
      .select();
    
    if (error) throw error;
    return data[0];
  },

  // LOW STOCK CHECK
  // PostgREST no compara dos columnas entre sí, así que se filtra en JS.
  async checkLowStock() {
    const { data, error } = await supabase
      .from('inventory')
      .select('*');

    if (error) throw error;
    return (data || []).filter((item) => item.min_stock != null && item.quantity <= item.min_stock);
  },

  // Check ficha médica via SND proxy Edge Function
  async checkFichaMedica(cedula, tipoDocumento) {
    const raw = String(cedula);
    // Solo se limpian los no-dígitos para Cédula de Identidad (formato numérico puro)
    const documento = tipoDocumento === 'Cédula de Identidad' ? raw.replace(/\D/g, '') : raw.trim();
    const tipoMap = {
      'Cédula de Identidad': 1,
      'Pasaporte': 2,
      'Otro': 3,
    };
    const idtipodocumento = tipoMap[tipoDocumento] ?? 1;
    const { data, error } = await supabase.functions.invoke('check-ficha-medica', {
      body: { documento, idtipodocumento },
    });
    if (error) throw error;
    return data;
  },

  // Manda un mensaje (parse_mode HTML de Telegram) al grupo del club vía la Edge Function
  // send-telegram. Solo admin, ejecutivo, presidente y presidente_categoria.
  async sendTelegram(html) {
    const { data, error } = await supabase.functions.invoke('send-telegram', { body: { html } });
    if (error) {
      // En respuestas 4xx/5xx el mensaje útil viene en el body de la función
      const detalle = await error.context?.json?.().catch(() => null);
      throw new Error(detalle?.error || error.message);
    }
    if (data?.error) throw new Error(data.error);
    return data;
  },

  // Bot de consultas por Telegram: estado de la vinculación del usuario logueado
  // (la RLS users_select_own deja leer su propia fila).
  async getTelegramVinculo(email) {
    const { data, error } = await supabase
      .from('user_permissions')
      .select('telegram_user_id')
      .eq('email', email)
      .maybeSingle();
    if (error) throw error;
    return { vinculado: !!data?.telegram_user_id };
  },

  // Código de un solo uso (10 minutos) para mandarle al bot con /vincular <código>.
  async generarCodigoTelegram() {
    const { data, error } = await supabase.rpc('generar_codigo_telegram');
    if (error) throw error;
    return data;
  },

  async desvincularTelegram() {
    const { error } = await supabase.rpc('desvincular_telegram');
    if (error) throw error;
  },

  async saveFichaMedicaHasta(playerId, hastaStr, currentUserEmail) {
    // hastaStr is DD/MM/YYYY — convert to YYYY-MM-DD for PostgreSQL
    const [d, m, y] = hastaStr.split('/');
    const isoDate = `${y}-${m}-${d}`;

    // Fetch old value for history
    const { data: old } = await supabase
      .from('players')
      .select('ficha_medica_hasta')
      .eq('id', playerId)
      .single();

    const { error } = await supabase
      .from('players')
      .update({ ficha_medica_hasta: isoDate })
      .eq('id', playerId);
    if (error) throw error;

    // Record history only if value changed
    if (old?.ficha_medica_hasta !== isoDate) {
      const { error: historyError } = await supabase
        .from('player_history')
        .insert([{
          player_id: playerId,
          field_name: 'ficha_medica_hasta',
          old_value: old?.ficha_medica_hasta ?? null,
          new_value: isoDate,
          changed_by: currentUserEmail || 'Unknown',
        }]);
      if (historyError) console.error('Error saving ficha médica history:', historyError);
    }
  },

  // Validate employee credentials via Edge Function
  //https://czboublvkbkvtbkmkqmx.supabase.co/functions/v1/validate-employee
  async validateEmployee(govId, employeeId) {
    const { data, error } = await supabase.functions.invoke('validate-employee', {
      body: { gov_id: govId, employee_id: employeeId }
    });

    if (error) throw error;
    if (data.error) throw new Error(data.error);

    return data.employee;
  },

  // Validate player credentials via Edge Function (gov_id as credential)
  async validatePlayer(govId) {
    const { data, error } = await supabase.functions.invoke('validate-player', {
      body: { gov_id: govId }
    });

    if (error) throw error;
    if (data.error) throw new Error(data.error);

    return data; // { player, already_submitted }
  },

  // Submit the player questionnaire (one-time)
  async submitPlayerQuestionnaire(playerId, answers) {
    const { error } = await supabase
      .from('player_questionnaire')
      .insert({ player_id: playerId, ...answers });

    if (error) throw error;
  },

  // Fetch the player questionnaire response (returns null if not submitted)
  async getPlayerQuestionnaire(playerId) {
    const { data, error } = await supabase
      .from('player_questionnaire')
      .select('*')
      .eq('player_id', playerId)
      .maybeSingle();
    if (error) throw error;
    return data;
  },

  async syncQuestionnaireToPlayer(playerId, fieldsToUpdate) {
    const { error } = await supabase
      .from('players')
      .update(fieldsToUpdate)
      .eq('id', playerId);
    if (error) throw error;
  },

  async uploadDocument(playerId, file, documentType) {
    try {
      const fileExt = file.name.split('.').pop();
      const fileName = `${playerId}/${documentType}_${Date.now()}.${fileExt}`;
      
      const { data, error } = await supabase.storage
        .from('player-documents')
        .upload(fileName, file);

      if (error) throw error;

      // Don't use getPublicUrl for private buckets
      // Just save the file path
      await supabase.from('player_documents').insert({
        player_id: playerId,
        document_type: documentType,
        file_path: fileName,
        file_url: fileName, // Store path, not URL
        uploaded_at: new Date().toISOString()
      });

      return fileName;
    } catch (error) {
      console.error('Error uploading document:', error);
      throw error;
    }
  },

  async getPlayerDocuments(playerId) {
    const { data, error } = await supabase
      .from('player_documents')
      .select('*')
      .eq('player_id', playerId)
      .order('uploaded_at', { ascending: false });

    if (error) throw error;
    return data;
  },

  async getDocumentUrl(filePath) {
    const { data, error } = await supabase.storage
      .from('player-documents')
      .createSignedUrl(filePath, 3600); // URL valid for 1 hour

    if (error) throw error;
    return data.signedUrl;
  },

  async deleteDocument(documentId, filePath) {
    // Delete from storage
    await supabase.storage
      .from('player-documents')
      .remove([filePath]);

    // Delete from database
    await supabase
      .from('player_documents')
      .delete()
      .eq('id', documentId);
  },

  async getUpcomingBirthdays(daysAhead = 7, categorias = null) {
    let query = supabase
      .from('players')
      .select('*')
      .eq('hide_player', false)
      .or('status.is.null,status.eq.activo');

    if (categorias && categorias.length > 0) {
      const cats = categorias.join(',');
      query = query.or(`categoria_juego.in.(${cats}),and(categoria_juego.is.null,categoria.in.(${cats}))`);
    }

    const { data: players, error } = await query;

    if (error) throw error;

    const today = new Date();
    today.setHours(0, 0, 0, 0); // Reset to start of day

    const upcoming = players.filter(player => {
      if (!player.date_of_birth) return false; // Skip players without birthdate
      
      const birthDate = parseDOB(player.date_of_birth);
      const thisYearBirthday = new Date(
        today.getFullYear(),
        birthDate.getMonth(),
        birthDate.getDate()
      );
      thisYearBirthday.setHours(0, 0, 0, 0);

      const daysUntil = Math.round((thisYearBirthday - today) / (1000 * 60 * 60 * 24));
      return daysUntil >= 0 && daysUntil <= daysAhead;
    });

    return upcoming.map(player => {
      const birthDate = parseDOB(player.date_of_birth);
      const thisYearBirthday = new Date(
        today.getFullYear(),
        birthDate.getMonth(),
        birthDate.getDate()
      );
      thisYearBirthday.setHours(0, 0, 0, 0);

      return {
        ...player,
        daysUntilBirthday: Math.round((thisYearBirthday - today) / (1000 * 60 * 60 * 24))
      };
    });
  },

  async getPlayersWithExpiredFichaMedica(categorias = null) {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const in30Days = new Date(today);
    in30Days.setDate(in30Days.getDate() + 30);
    const todayStr = today.toISOString().split('T')[0];
    const in30DaysStr = in30Days.toISOString().split('T')[0];

    let query = supabase
      .from('players')
      .select('id, name, name_visual, categoria, categoria_juego, ficha_medica_hasta, gov_id, celular, tipo_documento')
      .eq('hide_player', false)
      .or('status.is.null,status.eq.activo')
      .not('ficha_medica_hasta', 'is', null)
      .lte('ficha_medica_hasta', in30DaysStr)
      .order('ficha_medica_hasta', { ascending: true });

    if (categorias && categorias.length > 0) {
      const cats = categorias.join(',');
      query = query.or(`categoria_juego.in.(${cats}),and(categoria_juego.is.null,categoria.in.(${cats}))`);
    }

    const { data, error } = await query;
    if (error) throw error;
    return (data || []).map((p) => ({
      ...p,
      expiringSoon: p.ficha_medica_hasta >= todayStr && p.ficha_medica_hasta <= in30DaysStr,
      expired: p.ficha_medica_hasta < todayStr,
    }));
  },

  async getUpcomingBirthdaysDirigentes(days = 7) {
    try {
      const { data, error } = await supabase
        .from('dirigentes')
        .select('id, name, date_of_birth')
        .not('date_of_birth', 'is', null);

      if (error) throw error;

      const today = new Date();
      today.setHours(0, 0, 0, 0);
      const currentYear = today.getFullYear();
      
      const upcoming = data
        .filter(dirigente => dirigente.date_of_birth) // Filter out null birthdates first
        .map(dirigente => {
          const birthDate = parseDOB(dirigente.date_of_birth);
          const thisYearBirthday = new Date(currentYear, birthDate.getMonth(), birthDate.getDate());
          thisYearBirthday.setHours(0, 0, 0, 0);
          const nextYearBirthday = new Date(currentYear + 1, birthDate.getMonth(), birthDate.getDate());
          nextYearBirthday.setHours(0, 0, 0, 0);
          
          let daysUntil;
          if (thisYearBirthday >= today) {
            daysUntil = Math.round((thisYearBirthday - today) / (1000 * 60 * 60 * 24));
          } else {
            daysUntil = Math.round((nextYearBirthday - today) / (1000 * 60 * 60 * 24));
          }
          
          return {
            ...dirigente,
            daysUntilBirthday: daysUntil
          };
        })
        .filter(dirigente => dirigente.daysUntilBirthday <= days)
        .sort((a, b) => a.daysUntilBirthday - b.daysUntilBirthday);

      return upcoming;
    } catch (error) {
      console.error('Error fetching upcoming birthdays for dirigentes:', error);
      return [];
    }
  },

  //DIRIGENTES
  async getDirigentes() {
    try {
      const { data, error } = await supabase
        .from('dirigentes')
        .select('*')
        .order('name', { ascending: true });
      
      if (error) throw error;
      return data || [];
    } catch (error) {
      console.error('Error fetching dirigentes:', error);
      throw error;
    }
  },

  async addDirigente(dirigente) {
    try {
      const { data, error } = await supabase
        .from('dirigentes')
        .insert([dirigente])
        .select();
      
      if (error) throw error;
      return data[0];
    } catch (error) {
      console.error('Error adding dirigente:', error);
      throw error;
    }
  },

  async updateDirigente(id, dirigente) {
    try {
      const { data, error } = await supabase
        .from('dirigentes')
        .update(dirigente)
        .eq('id', id)
        .select();
      
      if (error) throw error;
      return data[0];
    } catch (error) {
      console.error('Error updating dirigente:', error);
      throw error;
    }
  },

  async deleteDirigente(id) {
    try {
      const { error } = await supabase
        .from('dirigentes')
        .delete()
        .eq('id', id);
      
      if (error) throw error;
    } catch (error) {
      console.error('Error deleting dirigente:', error);
      throw error;
    }
  },

  // TORNEOS
  // Update getTorneos to include funcionarios
  async getTorneos() {
    const { data, error } = await supabase
      .from('torneos')
      .select(`
        *,
        torneo_dirigentes(dirigente_id, dirigentes(id, name, rol, categoria)),
        torneo_players(player_id, players(id, name, categoria, posicion, gov_id, date_of_birth)),
        torneo_funcionarios(employee_id, employees(id, name, role, categoria)),
        jornadas(id, fecha, numero_jornada, fase, rival_id, rivales(id, name, badge_path), partidos(id, categoria, escenario, goles_local, goles_visitante))
      `)
      .order('start_date', { ascending: false });
    
    if (error) throw error;
    return data;
  },

  // Update addTorneo to include funcionarios
  async addTorneo(torneo, dirigenteIds, playerIds, employeeIds = []) {
    const torneoPayload = {
      ...torneo,
      posicion_resultado: torneo.posicion_resultado ?? null,
      resultado_playoff: torneo.resultado_playoff || null,
      comentario_resultado: torneo.comentario_resultado || null,
    };

    const { data: torneoData, error: torneoError } = await supabase
      .from('torneos')
      .insert([torneoPayload])
      .select()
      .single();

    if (torneoError) throw torneoError;

    // Insert dirigentes
    if (dirigenteIds.length > 0) {
      const dirigenteRecords = dirigenteIds.map(id => ({
        torneo_id: torneoData.id,
        dirigente_id: id
      }));
      
      const { error: dirError } = await supabase
        .from('torneo_dirigentes')
        .insert(dirigenteRecords);
      
      if (dirError) throw dirError;
    }

    // Insert players
    if (playerIds.length > 0) {
      const playerRecords = playerIds.map(id => ({
        torneo_id: torneoData.id,
        player_id: id
      }));
      
      const { error: playerError } = await supabase
        .from('torneo_players')
        .insert(playerRecords);
      
      if (playerError) throw playerError;
    }

    // Insert funcionarios
    if (employeeIds.length > 0) {
      const employeeRecords = employeeIds.map(id => ({
        torneo_id: torneoData.id,
        employee_id: id
      }));
      
      const { error: empError } = await supabase
        .from('torneo_funcionarios')
        .insert(employeeRecords);
      
      if (empError) throw empError;
    }

    return torneoData;
  },

  // Update updateTorneo to include funcionarios
  async updateTorneo(id, torneo, dirigenteIds = [], playerIds = [], employeeIds = []) {
    // First, update the torneo basic info
    const { error: updateError } = await supabase
      .from('torneos')
      .update({
        name: torneo.name,
        country: torneo.country,
        city: torneo.city,
        categoria: torneo.categoria,
        start_date: torneo.start_date,
        end_date: torneo.end_date,
        posicion_resultado: torneo.posicion_resultado ?? null,
        resultado_playoff: torneo.resultado_playoff ?? null,
        comentario_resultado: torneo.comentario_resultado ?? null,
      })
      .eq('id', id);

    if (updateError) throw updateError;

    // Delete existing relationships
    await supabase.from('torneo_dirigentes').delete().eq('torneo_id', id);
    await supabase.from('torneo_players').delete().eq('torneo_id', id);
    await supabase.from('torneo_funcionarios').delete().eq('torneo_id', id);

    // Insert new dirigentes relationships
    if (dirigenteIds.length > 0) {
      const dirigenteRecords = dirigenteIds.map(dirigente_id => ({
        torneo_id: id,
        dirigente_id
      }));
      const { error: dirError } = await supabase
        .from('torneo_dirigentes')
        .insert(dirigenteRecords);
      if (dirError) throw dirError;
    }

    // Insert new players relationships
    if (playerIds.length > 0) {
      const playerRecords = playerIds.map(player_id => ({
        torneo_id: id,
        player_id
      }));
      const { error: playError } = await supabase
        .from('torneo_players')
        .insert(playerRecords);
      if (playError) throw playError;
    }

    // Insert new funcionarios relationships
    if (employeeIds.length > 0) {
      const employeeRecords = employeeIds.map(employee_id => ({
        torneo_id: id,
        employee_id
      }));
      const { error: empError } = await supabase
        .from('torneo_funcionarios')
        .insert(employeeRecords);
      if (empError) throw empError;
    }
  },

  async deleteTorneo(id) {
    try {
      const { error } = await supabase
        .from('torneos')
        .delete()
        .eq('id', id);
      
      if (error) throw error;
    } catch (error) {
      console.error('Error deleting torneo:', error);
      throw error;
    }
  },

  // Get all comisiones with their dirigentes
  async getComisiones() {
    const { data, error } = await supabase
      .from('comisiones')
      .select(`
        *,
        comision_dirigentes (
          dirigente_id,
          dirigentes (*)
        )
      `)
      .order('name', { ascending: true });
    
    if (error) throw error;
    return data;
  },

  // Add a new comision
  async addComision(comision, dirigenteIds = []) {
    const { data: newComision, error: comisionError } = await supabase
      .from('comisiones')
      .insert([comision])
      .select()
      .single();

    if (comisionError) throw comisionError;

    if (dirigenteIds.length > 0) {
      const dirigenteRecords = dirigenteIds.map(dirigente_id => ({
        comision_id: newComision.id,
        dirigente_id
      }));
      const { error: dirError } = await supabase
        .from('comision_dirigentes')
        .insert(dirigenteRecords);
      if (dirError) throw dirError;
    }

    return newComision;
  },

  // Update comision
  async updateComision(id, comision, dirigenteIds = []) {
    const { error: updateError } = await supabase
      .from('comisiones')
      .update({
        name: comision.name,
        description: comision.description
      })
      .eq('id', id);

    if (updateError) throw updateError;

    await supabase.from('comision_dirigentes').delete().eq('comision_id', id);

    if (dirigenteIds.length > 0) {
      const dirigenteRecords = dirigenteIds.map(dirigente_id => ({
        comision_id: id,
        dirigente_id
      }));
      const { error: dirError } = await supabase
        .from('comision_dirigentes')
        .insert(dirigenteRecords);
      if (dirError) throw dirError;
    }
  },

  // Delete comision
  async deleteComision(id) {
    const { error } = await supabase
      .from('comisiones')
      .delete()
      .eq('id', id);
    
    if (error) throw error;
  },

  async updatePlayerNameVisual(playerId, nameVisual) {
    const { error } = await supabase
      .from('players')
      .update({ name_visual: nameVisual })
      .eq('id', playerId);
    
    if (error) throw error;
  },

  // Bulk update of the viático payment account (Google Form import).
  // updates: [{ id, cuenta_titular_tipo, cuenta_banco, cuenta_numero, cuenta_titular_nombre, cuenta_titular_documento }]
  async bulkUpdateCuentaViatico(updates, currentUserEmail) {
    // Fetch current values once for history
    const { data: oldRows, error: fetchError } = await supabase
      .from('players')
      .select(['id', ...CUENTA_VIATICO_FIELDS].join(', '))
      .in('id', updates.map(u => u.id));

    if (fetchError) throw fetchError;
    const oldById = Object.fromEntries(oldRows.map(r => [r.id, r]));

    const historyRecords = [];
    for (const { id, ...fields } of updates) {
      const { error } = await supabase
        .from('players')
        .update(fields)
        .eq('id', id);

      if (error) throw error;
      if (oldById[id]) historyRecords.push(...buildHistoryRecords(id, oldById[id], fields, currentUserEmail, CUENTA_VIATICO_FIELDS));
    }

    if (historyRecords.length > 0) {
      const { error: historyError } = await supabase
        .from('player_history')
        .insert(historyRecords);

      if (historyError) console.error('Error saving history:', historyError);
    }
  },

  // Create a change request
  async createPlayerChangeRequest(playerId, requestedBy, oldValues, newValues, notes = '') {
    const { data, error } = await supabase
      .from('player_change_requests')
      .insert([{
        player_id: playerId,
        requested_by: requestedBy,
        old_viatico: oldValues.viatico,
        old_complemento: oldValues.complemento,
        old_contrato: oldValues.contrato,
        new_viatico: newValues.viatico,
        new_complemento: newValues.complemento,
        new_contrato: newValues.contrato,
        request_notes: notes,
        status: CHANGE_REQUEST_STATUS.PENDING
      }])
      .select()
      .single();
    
    if (error) throw error;
    return data;
  },

  // Get pending change requests
  async getPendingChangeRequests() {
    const { data, error } = await supabase
      .from('player_change_requests')
      .select(`
        *,
        players (
          name,
          name_visual,
          categoria
        )
      `)
      .eq('status', CHANGE_REQUEST_STATUS.PENDING)
      .order('request_date', { ascending: false });
    
    if (error) throw error;
    return data;
  },

  // Check if a player already has a pending change request
  async hasPendingChangeRequest(playerId) {
    const { data, error } = await supabase
      .from('player_change_requests')
      .select('id')
      .eq('player_id', playerId)
      .eq('status', CHANGE_REQUEST_STATUS.PENDING)
      .limit(1)
      .maybeSingle();
    if (error) throw error;
    return data !== null;
  },

  // Update a pending change request (only creator can call this)
  async updatePlayerChangeRequest(requestId, newValues, notes) {
    const { error } = await supabase
      .from('player_change_requests')
      .update({
        new_viatico: newValues.viatico,
        new_complemento: newValues.complemento,
        new_contrato: newValues.contrato,
        request_notes: notes
      })
      .eq('id', requestId)
      .eq('status', CHANGE_REQUEST_STATUS.PENDING);
    if (error) throw error;
  },

  // Get all change requests (for history)
  async getAllChangeRequests() {
    const { data, error } = await supabase
      .from('player_change_requests')
      .select(`
        *,
        players (
          name,
          name_visual,
          categoria
        )
      `)
      .order('request_date', { ascending: false });
    
    if (error) throw error;
    return data;
  },

  // Approve change request
  async approveChangeRequest(requestId, reviewedBy, reviewNotes = '') {
    // Get the request
    const { data: request, error: fetchError } = await supabase
      .from('player_change_requests')
      .select('*')
      .eq('id', requestId)
      .single();
    
    if (fetchError) throw fetchError;
    
    // Get current player data to append to comentario_viatico
    const { data: player, error: playerError } = await supabase
      .from('players')
      .select('comentario_viatico')
      .eq('id', request.player_id)
      .single();
    
    if (playerError) throw playerError;
    
    // Build updated comentario_viatico with the request notes
    let updatedComentario = player.comentario_viatico || '';
    if (request.request_notes && request.request_notes.trim()) {
      const reviewDate = formatDate(new Date().toISOString());
      
      // Add separator if there's existing content
      if (updatedComentario.trim()) {
        updatedComentario += '\n\n';
      }
      
      updatedComentario += `${reviewDate}:\n${request.request_notes}`;
    }
    
    // Update player with new values (this will track history)
    await this.updatePlayer(
      request.player_id,
      {
        viatico: request.new_viatico,
        complemento: request.new_complemento,
        contrato: request.new_contrato,
        comentario_viatico: updatedComentario
      },
      reviewedBy // Use the reviewer's email for history tracking
    );
    
    // Update request status
    const { error: statusError } = await supabase
      .from('player_change_requests')
      .update({
        status: CHANGE_REQUEST_STATUS.APPROVED,
        reviewed_by: reviewedBy,
        review_date: new Date().toISOString(),
        review_notes: reviewNotes
      })
      .eq('id', requestId);
    
    if (statusError) throw statusError;
  },

  // Reject change request
  async rejectChangeRequest(requestId, reviewedBy, reviewNotes = '') {
    const { error } = await supabase
      .from('player_change_requests')
      .update({
        status: CHANGE_REQUEST_STATUS.REJECTED,
        reviewed_by: reviewedBy,
        review_date: new Date().toISOString(),
        review_notes: reviewNotes
      })
      .eq('id', requestId);

    if (error) throw error;
  },

  // Delete a pending change request (creator only)
  async deleteChangeRequest(requestId) {
    const { error } = await supabase
      .from('player_change_requests')
      .delete()
      .eq('id', requestId);

    if (error) throw error;
  },

  // ============================================================
  // RIVALES
  // ============================================================

  async getRivales() {
    const { data, error } = await supabase
      .from('rivales')
      .select('*')
      .order('name', { ascending: true });
    if (error) throw error;
    return data;
  },

  async addRival(rival) {
    const { data, error } = await supabase
      .from('rivales')
      .insert([rival])
      .select()
      .single();
    if (error) throw error;
    return data;
  },

  async addRivalesBulk(names) {
    const rows = names.map((name) => ({ name }));
    const { data, error } = await supabase
      .from('rivales')
      .insert(rows)
      .select();
    if (error) throw error;
    return data;
  },

  async updateRival(id, rival) {
    const { data, error } = await supabase
      .from('rivales')
      .update(rival)
      .eq('id', id)
      .select()
      .single();
    if (error) throw error;
    return data;
  },

  async deleteRival(id, badgePath = null) {
    const { error } = await supabase
      .from('rivales')
      .delete()
      .eq('id', id);
    if (error) throw error;
    if (badgePath) await this.removeRivalBadgeFile(badgePath);
  },

  // Bucket público: la URL se arma sin pedirle nada al servidor
  getRivalBadgeUrl(path) {
    if (!path) return null;
    return supabase.storage.from('rival-badges').getPublicUrl(path).data.publicUrl;
  },

  async uploadRivalBadge(rival, file) {
    const fileExt = file.name.split('.').pop().toLowerCase();
    // Nombre único por subida: no hace falta upsert y no queda la imagen vieja en caché
    const path = `${rival.id}/${Date.now()}.${fileExt}`;
    const { error: uploadError } = await supabase.storage
      .from('rival-badges')
      .upload(path, file, { contentType: file.type, cacheControl: '31536000' });
    if (uploadError) throw uploadError;

    const { error } = await supabase
      .from('rivales')
      .update({ badge_path: path })
      .eq('id', rival.id);
    if (error) {
      await this.removeRivalBadgeFile(path);
      throw error;
    }
    if (rival.badge_path) await this.removeRivalBadgeFile(rival.badge_path);
    return path;
  },

  async removeRivalBadge(rival) {
    const { error } = await supabase
      .from('rivales')
      .update({ badge_path: null })
      .eq('id', rival.id);
    if (error) throw error;
    if (rival.badge_path) await this.removeRivalBadgeFile(rival.badge_path);
  },

  // Un archivo huérfano no rompe nada: se registra y se sigue
  async removeRivalBadgeFile(path) {
    const { error } = await supabase.storage.from('rival-badges').remove([path]);
    if (error) console.error('Error al borrar el escudo:', error);
  },

  // ============================================================
  // FOTOS DE JUGADORES (bucket privado `player-photos`)
  // ============================================================

  // Links firmados de varias fotos en una sola llamada (ver utils/playerPhotos.js)
  async getPlayerPhotoUrls(paths) {
    if (!paths?.length) return [];
    const { data, error } = await supabase.storage
      .from('player-photos')
      .createSignedUrls(paths, PLAYER_PHOTO_URL_VIGENCIA_S);
    if (error) throw error;
    return data;
  },

  async uploadPlayerPhoto(player, blob) {
    const ext = blob.type === 'image/webp' ? 'webp' : 'jpg';
    // Nombre único por subida: no hace falta upsert y los links guardados nunca muestran la foto vieja
    const path = `${player.id}/${Date.now()}.${ext}`;
    const { error: uploadError } = await supabase.storage
      .from('player-photos')
      .upload(path, blob, { contentType: blob.type, cacheControl: '31536000' });
    if (uploadError) throw uploadError;

    try {
      await this.setPlayerFotoPath(player.id, path);
    } catch (err) {
      await this.removePlayerPhotoFile(path);
      throw err;
    }
    if (player.foto_path) await this.removePlayerPhotoFile(player.foto_path);
    this.logPlayerPhoto('player_photo_uploaded', player);
    return path;
  },

  async removePlayerPhoto(player) {
    await this.setPlayerFotoPath(player.id, null);
    if (player.foto_path) await this.removePlayerPhotoFile(player.foto_path);
    this.logPlayerPhoto('player_photo_removed', player);
  },

  // Si la RLS de players filtra la fila, el update no da error: afecta 0 filas. Se controla para
  // no borrar la foto vigente ni dejar foto_path apuntando a un archivo que ya no existe.
  async setPlayerFotoPath(playerId, path) {
    const { data, error } = await supabase
      .from('players')
      .update({ foto_path: path })
      .eq('id', playerId)
      .select('id');
    if (error) throw error;
    if (!data?.length) throw new Error('No tenés permiso para cambiar la foto de este jugador');
  },

  // Registro en Actividad (fire-and-forget): son fotos de menores
  async logPlayerPhoto(action, player) {
    const { data } = await supabase.auth.getSession();
    this.logActivity(action, data?.session?.user?.email || null, 'player', player.id, {
      jugador: player.name_visual || player.name,
    });
  },

  // Un archivo huérfano no rompe nada: se registra y se sigue
  async removePlayerPhotoFile(path) {
    const { error } = await supabase.storage.from('player-photos').remove([path]);
    if (error) console.error('Error al borrar la foto:', error);
  },

  // ============================================================
  // APP SETTINGS
  // ============================================================

  async getAppSettings() {
    const { data, error } = await supabase.from('app_settings').select('*');
    if (error) throw error;
    // Convert array of { key, value } rows to a plain object
    return (data || []).reduce((acc, row) => {
      acc[row.key] = row.value;
      return acc;
    }, {});
  },

  async updateAppSetting(key, value) {
    const { error } = await supabase
      .from('app_settings')
      .upsert({ key, value: String(value) }, { onConflict: 'key' });
    if (error) throw error;
  },

  // ============================================================
  // USER PERMISSIONS (admin-only)
  // ============================================================

  async listUserPermissions() {
    const { data, error } = await supabase
      .from('user_permissions')
      .select('*')
      .order('email', { ascending: true });
    if (error) throw error;
    return data;
  },

  async inviteUser(email, role, permissions) {
    // Explicitly pass the session token to ensure auth reaches the Edge Function
    const { data: { session } } = await supabase.auth.getSession();
    const headers = {};
    if (session?.access_token) {
      headers['Authorization'] = `Bearer ${session.access_token}`;
    }

    const { data, error } = await supabase.functions.invoke('invite-user', {
      headers,
      body: {
        email,
        role,
        permissions,
        redirectTo: window.location.origin,
      },
    });
    if (error) throw error;
    if (data?.error) throw new Error(data.error);
    return data;
  },

  async changePassword(email, currentPassword, newPassword) {
    // Re-verify the current password so an unattended session can't take over the account
    const { error: signInError } = await supabase.auth.signInWithPassword({ email, password: currentPassword });
    if (signInError) throw new Error('La contraseña actual es incorrecta.');
    const { error } = await supabase.auth.updateUser({ password: newPassword });
    if (error) throw error;
  },

  async generatePasswordResetLink(email) {
    const { data: { session } } = await supabase.auth.getSession();
    const headers = {};
    if (session?.access_token) {
      headers['Authorization'] = `Bearer ${session.access_token}`;
    }
    const { data, error } = await supabase.functions.invoke('reset-password-link', {
      headers,
      body: { email, redirectTo: window.location.origin },
    });
    if (error) throw error;
    if (data?.error) throw new Error(data.error);
    return data; // { reset_link }
  },

  async updateUserPermissions(email, updates) {
    const { error } = await supabase
      .from('user_permissions')
      .update(updates)
      .eq('email', email);
    if (error) throw error;
    // Log silently — fetch session to identify who made the change
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (session?.user?.email) {
        await this.logActivity('permission_change', session.user.email, 'user', null, { target_email: email, changes: updates });
      }
    } catch (_) { /* non-blocking */ }
  },

  async deleteUserPermissions(email) {
    const { error } = await supabase
      .from('user_permissions')
      .delete()
      .eq('email', email);
    if (error) throw error;
  },

  // ============================================================
  // JORNADAS + PARTIDOS
  // ============================================================

  async getJornadas() {
    const { data, error } = await supabase
      .from('jornadas')
      .select(`
        *,
        rivales(id, name, badge_path),
        torneos(id, name),
        partidos(
          *,
          partido_players(
            id, player_id, tipo, posicion, orden, minuto_entrada, minuto_salida,
            players(id, name, name_visual, categoria)
          ),
          partido_eventos(id, tipo, player_id, minuto, fechas_suspension),
          partido_suspension_ajustes(id, player_id, accion, motivo)
        )
      `)
      .order('fecha', { ascending: false });
    if (error) throw error;
    return data;
  },

  /**
   * Crea una jornada y sus partidos en batch: los 5 (uno por categoría) o, con `categoria`
   * (Semifinal / Final), uno solo. Ver armarPartidosJornada.
   * @param {object} jornadaData  - { rival_id, fecha, fase, numero_jornada, torneo_id }
   * @param {string} escenarioBase - 'Local' | 'Visitante' | 'Neutral'
   */
  async addJornada(jornadaData, escenarioBase, { categoria = null } = {}) {
    const { data: jornada, error: jornadaError } = await supabase
      .from('jornadas')
      .insert([jornadaData])
      .select()
      .single();
    if (jornadaError) throw jornadaError;

    const partidos = armarPartidosJornada(jornada, escenarioBase, categoria);

    const { error: partidosError } = await supabase
      .from('partidos')
      .insert(partidos);
    if (partidosError) throw partidosError;

    return jornada;
  },

  async updateJornada(id, jornadaData) {
    // jornadaData: { rival_id, fecha, fase, numero_jornada }
    // No tocamos el escenario de los partidos existentes
    const { data: old, error: oldError } = await supabase
      .from('jornadas')
      .select('fecha, partidos(id, categoria, fecha)')
      .eq('id', id)
      .single();
    if (oldError) throw oldError;

    const { error } = await supabase
      .from('jornadas')
      .update(jornadaData)
      .eq('id', id);
    if (error) throw error;

    // Si cambió la fecha, mover los partidos que seguían en su fecha por defecto.
    // Los que se reprogramaron a mano conservan su fecha.
    if (!jornadaData.fecha || jornadaData.fecha === old.fecha) return;
    for (const p of old.partidos || []) {
      if (p.fecha && p.fecha !== fechaPartidoDefaultEnJornada(old, p.categoria)) continue;
      const { error: pError } = await supabase
        .from('partidos')
        .update({ fecha: fechaPartidoDefaultEnJornada({ ...old, fecha: jornadaData.fecha }, p.categoria) })
        .eq('id', p.id);
      if (pError) throw pError;
    }
  },

  async deleteJornada(id) {
    // partidos y partido_players se eliminan en cascada por FK ON DELETE CASCADE
    const { error } = await supabase
      .from('jornadas')
      .delete()
      .eq('id', id);
    if (error) throw error;
  },

  /**
   * Actualiza los datos de un partido individual, su planilla de jugadores y sus eventos.
   * @param {string} id - partido id
   * @param {object} partidoData - { escenario, cesped, goles_local, goles_visitante }
   * @param {Array}  titulares   - [{ player_id, posicion, orden }]  (max 11)
   * @param {Array}  suplentes   - [{ player_id, orden }]            (max 10)
   * @param {Array}  eventos     - [{ player_id, tipo }] tipo: 'gol' | 'amarilla' | 'roja'
   * @param {Array|null} ajustes - [{ player_id, accion: 'quitar' | 'agregar', motivo }]; null = no tocar
   *                               (solo los admins pueden escribir ajustes de suspensión)
   */
  async updatePartido(id, partidoData, titulares = [], suplentes = [], eventos = [], ajustes = null) {
    // 1. Actualizar datos del partido
    const { error: updateError } = await supabase
      .from('partidos')
      .update(partidoData)
      .eq('id', id);
    if (updateError) throw updateError;

    // 2. Eliminar planilla existente (delete-then-reinsert)
    const { error: deleteError } = await supabase
      .from('partido_players')
      .delete()
      .eq('partido_id', id);
    if (deleteError) throw deleteError;

    // 3. Insertar titulares
    if (titulares.length > 0) {
      const titularRecords = titulares.map(t => ({
        partido_id: id,
        player_id: t.player_id,
        tipo: 'titular',
        posicion: t.posicion,
        orden: t.orden,
        minuto_entrada: null,
        minuto_salida: t.minuto_salida ?? null,
      }));
      const { error: titError } = await supabase
        .from('partido_players')
        .insert(titularRecords);
      if (titError) throw titError;
    }

    // 4. Insertar suplentes
    if (suplentes.length > 0) {
      const suplenteRecords = suplentes.map(s => ({
        partido_id: id,
        player_id: s.player_id,
        tipo: 'suplente',
        posicion: null,
        orden: s.orden,
        minuto_entrada: s.minuto_entrada ?? null,
        minuto_salida: s.minuto_salida ?? null,
      }));
      const { error: supError } = await supabase
        .from('partido_players')
        .insert(suplenteRecords);
      if (supError) throw supError;
    }

    // 5. Eliminar eventos existentes y reinsertar
    const { error: delEvError } = await supabase
      .from('partido_eventos')
      .delete()
      .eq('partido_id', id);
    if (delEvError) throw delEvError;

    if (eventos.length > 0) {
      const evRecords = eventos.map(e => ({
        partido_id: id,
        player_id: e.player_id,
        tipo: e.tipo,
        minuto: e.minuto ?? null,
        fechas_suspension: e.fechas_suspension ?? null,
      }));
      const { error: evError } = await supabase
        .from('partido_eventos')
        .insert(evRecords);
      if (evError) throw evError;
    }

    // 6. Ajustes manuales de suspensión (solo admin)
    if (ajustes === null) return;
    const { error: delAjError } = await supabase
      .from('partido_suspension_ajustes')
      .delete()
      .eq('partido_id', id);
    if (delAjError) throw delAjError;

    if (ajustes.length > 0) {
      const { error: ajError } = await supabase
        .from('partido_suspension_ajustes')
        .insert(ajustes.map(a => ({
          partido_id: id,
          player_id: a.player_id,
          accion: a.accion,
          motivo: a.motivo || null,
        })));
      if (ajError) throw ajError;
    }
  },

  /**
   * Guarda los COMET ID aprendidos al importar una planilla.
   * @param {Array<{player_id, comet_id}>} list
   */
  async setPlayersCometIds(list = []) {
    for (const { player_id, comet_id } of list) {
      const { error } = await supabase
        .from('players')
        .update({ comet_id })
        .eq('id', player_id);
      if (error) {
        if (error.code === '23505') {
          const { data: owner } = await supabase
            .from('players')
            .select('name')
            .eq('comet_id', comet_id)
            .maybeSingle();
          throw new Error(`El COMET ID ${comet_id} ya está asignado a ${owner?.name || 'otro jugador'}.`);
        }
        throw error;
      }
    }
  },

  // BULK OPERATIONS
  async bulkUpdatePlayers(ids, fields) {
    const { data, error } = await supabase
      .from('players')
      .update(fields)
      .in('id', ids)
      .select();

    if (error) throw error;
    return data;
  },

  async bulkAdjustInventory(adjustments) {
    // adjustments: [{ id, quantity }]
    const results = [];
    for (const adj of adjustments) {
      const { data, error } = await supabase
        .from('inventory')
        .update({ quantity: adj.quantity })
        .eq('id', adj.id)
        .select();
      if (error) throw error;
      results.push(data[0]);
    }
    return results;
  },

  async bulkAddPlayers(players) {
    const { data, error } = await supabase
      .from('players')
      .insert(players)
      .select();

    if (error) throw error;
    return data;
  },

  async bulkUpdatePlayerFields(updates) {
    // updates: [{ id, ...fields }]
    for (const { id, ...fields } of updates) {
      const { error } = await supabase
        .from('players')
        .update(fields)
        .eq('id', id);
      if (error) throw error;
    }
  },

  // ── Injuries ──────────────────────────────────────────
  async getInjuries() {
    const { data, error } = await supabase
      .from('player_injuries')
      .select('*')
      .order('fecha_inicio', { ascending: false });

    if (error) throw error;
    return data;
  },

  async addInjury(injury) {
    const { data, error } = await supabase
      .from('player_injuries')
      .insert([injury])
      .select();

    if (error) throw error;
    return data[0];
  },

  async updateInjury(id, fields) {
    const { data, error } = await supabase
      .from('player_injuries')
      .update(fields)
      .eq('id', id)
      .select();

    if (error) throw error;
    return data[0];
  },

  async dischargeInjury(id) {
    const d = new Date();
    const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const { data, error } = await supabase
      .from('player_injuries')
      .update({ fecha_alta: today })
      .eq('id', id)
      .select();

    if (error) throw error;
    return data[0];
  },

  // ============================================================
  // SPRINTS
  // ============================================================

  async getSprints() {
    const { data, error } = await supabase
      .from('sprints')
      .select('*')
      .order('fecha_inicio', { ascending: false });
    if (error) throw error;
    return data || [];
  },

  async getOrCreateCurrentSprint() {
    const today = new Date();
    const dayOfWeek = today.getDay(); // 0=Dom, 1=Lun, ..., 6=Sab
    const diff = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
    const monday = new Date(today);
    monday.setDate(today.getDate() + diff);
    const sunday = new Date(monday);
    sunday.setDate(monday.getDate() + 6);

    const toISO = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const fechaInicio = toISO(monday);
    const fechaFin = toISO(sunday);

    const opts = { day: 'numeric', month: 'short' };
    const startLabel = monday.toLocaleDateString('es-UY', opts);
    const endLabel = sunday.toLocaleDateString('es-UY', opts);
    const nombre = `Semana ${startLabel} – ${endLabel}`;

    const { data, error } = await supabase
      .from('sprints')
      .upsert([{ nombre, fecha_inicio: fechaInicio, fecha_fin: fechaFin }], { onConflict: 'fecha_inicio' })
      .select()
      .single();
    if (error) throw error;
    return data;
  },

  async addSprint({ fecha_inicio, fecha_fin }) {
    const start = new Date(fecha_inicio + 'T00:00:00');
    const end = new Date(fecha_fin + 'T00:00:00');
    const opts = { day: 'numeric', month: 'short' };
    const nombre = `Semana ${start.toLocaleDateString('es-UY', opts)} – ${end.toLocaleDateString('es-UY', opts)}`;
    const { data, error } = await supabase
      .from('sprints')
      .upsert([{ nombre, fecha_inicio, fecha_fin }], { onConflict: 'fecha_inicio' })
      .select()
      .single();
    if (error) throw error;
    return data;
  },

  async rolloverIncompleteTareas(fromSprintId, toSprintId) {
    const { error } = await supabase
      .from('tareas')
      .update({ sprint_id: toSprintId })
      .eq('sprint_id', fromSprintId)
      .neq('estado', 'Completado');
    if (error) throw error;
  },

  // ============================================================
  // TAREAS
  // ============================================================

  async getTareas() {
    const { data, error } = await supabase
      .from('tareas')
      .select('*, sprints(id, nombre, fecha_inicio, fecha_fin)')
      .order('created_at', { ascending: false });
    if (error) throw error;
    return data || [];
  },

  async addTarea(tarea) {
    const { data, error } = await supabase
      .from('tareas')
      .insert([tarea])
      .select('*, sprints(id, nombre, fecha_inicio, fecha_fin)')
      .single();
    if (error) throw error;
    return data;
  },

  async updateTarea(id, updates) {
    const { data, error } = await supabase
      .from('tareas')
      .update(updates)
      .eq('id', id)
      .select('*, sprints(id, nombre, fecha_inicio, fecha_fin)')
      .single();
    if (error) throw error;
    return data;
  },

  async deleteTarea(id) {
    const { error } = await supabase
      .from('tareas')
      .delete()
      .eq('id', id);
    if (error) throw error;
  },

  // ============================================================
  // ACTIVITY LOG
  // ============================================================

  async logActivity(actionType, performedBy, targetType, targetId, details) {
    try {
      const { error } = await supabase.from('activity_log').insert([{
        action_type: actionType,
        performed_by: performedBy,
        target_type: targetType || null,
        target_id: targetId || null,
        details: details || null,
      }]);
      if (error) console.error('logActivity error:', error);
    } catch (err) {
      console.error('logActivity unexpected error:', err);
    }
  },

  // Shared filters for the Actividad tab: fromDate / toDate are ISO timestamps,
  // performer is an email. Each table uses its own timestamp and performer column.
  async getActivityLog({ limit = 200, offset = 0, fromDate, toDate, performer, actionTypes } = {}) {
    let query = supabase
      .from('activity_log')
      .select('*')
      .order('created_at', { ascending: false })
      .range(offset, offset + limit - 1);
    if (fromDate) query = query.gte('created_at', fromDate);
    if (toDate) query = query.lte('created_at', toDate);
    if (performer) query = query.eq('performed_by', performer);
    if (actionTypes) query = query.in('action_type', actionTypes);
    const { data, error } = await query;
    if (error) throw error;
    return data;
  },

  async getPlayerHistoryAll({ limit = 200, offset = 0, fromDate, toDate, performer } = {}) {
    let query = supabase
      .from('player_history')
      .select(`
        *,
        players ( name, name_visual, categoria )
      `)
      .order('changed_at', { ascending: false })
      .range(offset, offset + limit - 1);
    if (fromDate) query = query.gte('changed_at', fromDate);
    if (toDate) query = query.lte('changed_at', toDate);
    if (performer) query = query.eq('changed_by', performer);
    const { data, error } = await query;
    if (error) throw error;
    return data;
  },

  async getResolvedChangeRequests({ limit = 200, offset = 0, fromDate, toDate, performer, statuses } = {}) {
    let query = supabase
      .from('player_change_requests')
      .select(`
        *,
        players ( name, name_visual, categoria )
      `)
      .order('review_date', { ascending: false })
      .range(offset, offset + limit - 1);
    query = statuses ? query.in('status', statuses) : query.neq('status', 'pending');
    if (fromDate) query = query.gte('review_date', fromDate);
    if (toDate) query = query.lte('review_date', toDate);
    if (performer) query = query.eq('reviewed_by', performer);
    const { data, error } = await query;
    if (error) throw error;
    return data;
  },
};