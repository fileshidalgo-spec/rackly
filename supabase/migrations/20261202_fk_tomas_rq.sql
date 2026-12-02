-- RACKLY — 2026-12-02 · Raíz del «(sin RQ)» en el tablero por línea.
--
-- rq_atencion_tomas (LEDGER de salidas) NO tenía FK hacia rq_atenciones:
-- al eliminar una RQ, sus tomas quedaban huérfanas y el tablero las
-- mostraba como «(sin RQ)» (66 casos: 26 del 2026-12-02 = 1,394,716 und).
-- Los ítems sí tenían CASCADE — el ledger era el único huérfano posible.
--
-- La limpieza de las 66 filas se hizo como operación de datos (con backup
-- CSV previo); esta migración deja la GARANTÍA estructural para siempre:

ALTER TABLE public.rq_atencion_tomas
  ADD CONSTRAINT rq_atencion_tomas_rq_id_fkey
  FOREIGN KEY (rq_id) REFERENCES public.rq_atenciones(id) ON DELETE CASCADE;
