import {
  Column,
  CreateDateColumn,
  DeleteDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
  VersionColumn,
} from 'typeorm';

/**
 * The user-metadata table the e2e apps persist to: the columns the e2e
 * update schemas write, plus the row bookkeeping.
 */
@Entity('e2e_user_metadata')
export class UserMetadataTableFixture {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Column() userId!: string;
  @Column({ type: 'varchar', nullable: true }) firstName?: string | null;
  @Column({ type: 'varchar', nullable: true }) lastName?: string | null;
  @Column({ type: 'varchar', nullable: true }) email?: string | null;
  @Column({ type: 'varchar', nullable: true }) bio?: string | null;
  @Column({ type: 'varchar', nullable: true }) location?: string | null;
  @Column({ type: 'varchar', nullable: true }) username?: string | null;
  @Column({ type: 'varchar', nullable: true }) notifyEmail?: string | null;
  @CreateDateColumn() dateCreated!: Date;
  @UpdateDateColumn() dateUpdated!: Date;
  @DeleteDateColumn() dateDeleted!: Date | null;
  @VersionColumn() version!: number;
}
