-- Ejecutar en la base de datos QA seleccionada, con la app detenida.
-- ALTER TABLE confirma cada sentencia por separado: respaldar antes de ejecutar.
-- Solo cambia columnas de texto libre. Las columnas con claves foráneas quedan intactas.
-- utf8mb4_unicode_ci funciona en MySQL 5.7/8.x y MariaDB.

ALTER TABLE contacts
  DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci,
  MODIFY name VARCHAR(120) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NULL;

ALTER TABLE requests
  DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci,
  MODIFY summary TEXT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NULL,
  MODIFY admin_reason TEXT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NULL;

ALTER TABLE incoming_messages
  DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci,
  MODIFY text TEXT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NULL;

ALTER TABLE outgoing_messages
  DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci,
  MODIFY body TEXT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL;

ALTER TABLE transfer_settings
  DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci,
  MODIFY instructions TEXT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL;

-- Todas estas columnas deben mostrar utf8mb4_unicode_ci.
SELECT TABLE_NAME, COLUMN_NAME, CHARACTER_SET_NAME, COLLATION_NAME
FROM information_schema.COLUMNS
WHERE TABLE_SCHEMA = DATABASE()
  AND (TABLE_NAME, COLUMN_NAME) IN (
    ('contacts', 'name'),
    ('requests', 'summary'),
    ('requests', 'admin_reason'),
    ('incoming_messages', 'text'),
    ('outgoing_messages', 'body'),
    ('transfer_settings', 'instructions')
  )
ORDER BY TABLE_NAME, COLUMN_NAME;

-- Para que las tablas nuevas también hereden utf8mb4, un usuario con ALTER
-- sobre la base puede ejecutar por separado (sustituir NOMBRE_BASE_QA):
-- ALTER DATABASE `NOMBRE_BASE_QA` DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
