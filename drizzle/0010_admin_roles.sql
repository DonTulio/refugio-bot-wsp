ALTER TABLE `admins` ADD `role` enum('admin','operator') DEFAULT 'admin' NOT NULL;--> statement-breakpoint
ALTER TABLE `admins` ADD `hidden` boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `admins` ADD `active` boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE `admins` ADD `display_name` varchar(80);--> statement-breakpoint
ALTER TABLE `admins` ADD `last_login_at` timestamp;