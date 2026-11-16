CREATE TABLE `withdrawal_locks` (
	`contact_jid` varchar(100) NOT NULL,
	`request_id` varchar(36) NOT NULL,
	`created_at` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `withdrawal_locks_contact_jid` PRIMARY KEY(`contact_jid`),
	CONSTRAINT `withdrawal_locks_request_id_unique` UNIQUE(`request_id`)
);
--> statement-breakpoint
ALTER TABLE `requests` MODIFY COLUMN `status` enum('collecting','awaiting_client_confirmation','awaiting_approval','approved','processing','awaiting_payout','completed','rejected','cancelled','insufficient_funds','simulated','needs_review') NOT NULL;--> statement-breakpoint
ALTER TABLE `requests` ADD `client_confirmed_at` timestamp;--> statement-breakpoint
ALTER TABLE `withdrawal_locks` ADD CONSTRAINT `withdrawal_locks_contact_jid_contacts_jid_fk` FOREIGN KEY (`contact_jid`) REFERENCES `contacts`(`jid`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `withdrawal_locks` ADD CONSTRAINT `withdrawal_locks_request_id_requests_id_fk` FOREIGN KEY (`request_id`) REFERENCES `requests`(`id`) ON DELETE no action ON UPDATE no action;