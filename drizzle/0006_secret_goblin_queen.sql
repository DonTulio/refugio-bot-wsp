CREATE TABLE `balance_queries` (
	`contact_jid` varchar(100) NOT NULL,
	`query_id` varchar(36) NOT NULL,
	`webgun_user` varchar(20) NOT NULL,
	`status` enum('pending','checking','ready','failed','consumed') NOT NULL,
	`balance` bigint,
	`attempts` int NOT NULL DEFAULT 0,
	`lease_until` timestamp,
	`created_at` timestamp NOT NULL DEFAULT (now()),
	`updated_at` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `balance_queries_contact_jid` PRIMARY KEY(`contact_jid`)
);
--> statement-breakpoint
CREATE TABLE `pending_recharge_proofs` (
	`contact_jid` varchar(100) NOT NULL,
	`source_message_id` varchar(160) NOT NULL,
	`media_data` longtext NOT NULL,
	`media_mime` varchar(100) NOT NULL,
	`created_at` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `pending_recharge_proofs_contact_jid` PRIMARY KEY(`contact_jid`)
);
--> statement-breakpoint
ALTER TABLE `balance_queries` ADD CONSTRAINT `balance_queries_contact_jid_contacts_jid_fk` FOREIGN KEY (`contact_jid`) REFERENCES `contacts`(`jid`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `pending_recharge_proofs` ADD CONSTRAINT `pending_recharge_proofs_contact_jid_contacts_jid_fk` FOREIGN KEY (`contact_jid`) REFERENCES `contacts`(`jid`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `balance_queries_status_lease_idx` ON `balance_queries` (`status`,`lease_until`);--> statement-breakpoint
CREATE INDEX `pending_recharge_proofs_created_idx` ON `pending_recharge_proofs` (`created_at`);