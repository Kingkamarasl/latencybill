-- rollback:
--   DROP TABLE IF EXISTS network_flows;
-- Additive NetFlow v5 telemetry storage. Does not alter existing billing/session data.

CREATE TABLE IF NOT EXISTS network_flows (
    id BIGSERIAL PRIMARY KEY,
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    device_id UUID NOT NULL REFERENCES mikrotik_devices(id) ON DELETE CASCADE,
    customer_id UUID REFERENCES customers(id) ON DELETE SET NULL,
    exporter_ip INET NOT NULL,
    src_ip INET NOT NULL,
    dst_ip INET NOT NULL,
    src_port INTEGER NOT NULL,
    dst_port INTEGER NOT NULL,
    protocol SMALLINT NOT NULL,
    tcp_flags SMALLINT,
    tos SMALLINT,
    input_interface INTEGER,
    output_interface INTEGER,
    packets BIGINT NOT NULL,
    bytes BIGINT NOT NULL,
    flow_started_at TIMESTAMP WITH TIME ZONE NOT NULL,
    flow_ended_at TIMESTAMP WITH TIME ZONE NOT NULL,
    export_sequence BIGINT NOT NULL,
    record_index SMALLINT NOT NULL,
    fingerprint CHAR(64) NOT NULL,
    received_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    UNIQUE (device_id, fingerprint)
);

CREATE INDEX IF NOT EXISTS idx_network_flows_tenant_received
    ON network_flows(tenant_id, received_at DESC);
CREATE INDEX IF NOT EXISTS idx_network_flows_device_received
    ON network_flows(tenant_id, device_id, received_at DESC);
CREATE INDEX IF NOT EXISTS idx_network_flows_customer_received
    ON network_flows(tenant_id, customer_id, received_at DESC)
    WHERE customer_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_network_flows_src_ip
    ON network_flows(tenant_id, src_ip);
CREATE INDEX IF NOT EXISTS idx_network_flows_dst_ip
    ON network_flows(tenant_id, dst_ip);
