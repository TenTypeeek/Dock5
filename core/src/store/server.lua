-- Written by Dock5: it gives players what they bought in your Tebex store.
-- Change rewards on the Store page in Dock5. This file is overwritten; custom.lua is yours.

local RESOURCE = GetCurrentResourceName()

local function read(name)
    local text = LoadResourceFile(RESOURCE, name)
    return text and json.decode(text) or nil
end

-- pending: bought, not handed over yet. done: purchases already taken, so none counts twice.
local data = read('deliveries.json') or {}
data.pending = data.pending or {}
data.history = data.history or {}
-- An empty table reads back marked as a list, which would not keep the names put in it.
if not data.done or next(data.done) == nil then data.done = {} end

local function save()
    SaveResourceFile(RESOURCE, 'deliveries.json', json.encode(data), -1)
end

local function log(text)
    print(('[store] %s'):format(text))
end

local function reward(id)
    for _, r in ipairs(read('rewards.json') or {}) do
        if r.id == id then return r end
    end
end

--- The things one purchase is owed, copied so a later edit does not change them.
local function owed(id, quantity)
    local r = reward(id)
    if not r then return nil end
    local list = {}
    for _, g in ipairs(r.give) do
        list[#list + 1] = { kind = g.kind, name = g.name, amount = g.amount * quantity }
    end
    return list
end

-- {id} from Tebex is the buyer's Cfx.re (FiveM) id.
local function identifier(id)
    if id:match('^%d+$') then return 'fivem:' .. id end
    return id
end

local function find(wanted)
    for _, src in ipairs(GetPlayers()) do
        for _, own in ipairs(GetPlayerIdentifiers(src)) do
            if own == wanted then return tonumber(src) end
        end
    end
end

local function started(name)
    return GetResourceState(name) == 'started'
end

--- The player's character, once loaded. nil while they are still choosing one.
local function character(src)
    if started('qbx_core') then
        return 'qb', exports.qbx_core:GetPlayer(src)
    elseif started('qb-core') then
        return 'qb', exports['qb-core']:GetCoreObject().Functions.GetPlayer(src)
    elseif started('es_extended') then
        return 'esx', exports.es_extended:getSharedObject().GetPlayerFromId(src)
    end
    return 'none', true
end

local function give(src, kind, player, g)
    if g.kind == 'custom' then
        local run = Custom[g.name]
        if not run then return false, ('custom.lua has no function called %s'):format(g.name) end
        return run(src, g.amount) == true, 'the function did not return true'
    end
    if g.kind == 'money' then
        if kind == 'qb' then
            return player.Functions.AddMoney(g.name, g.amount, 'tebex') ~= false, 'the money was refused'
        elseif kind == 'esx' then
            player.addAccountMoney(g.name == 'cash' and 'money' or g.name, g.amount)
            return true
        end
        return false, 'money needs Qbox, QBCore or ESX'
    end
    if started('ox_inventory') then
        local added = exports.ox_inventory:AddItem(src, g.name, g.amount)
        return added and true or false, 'the inventory is full or the item does not exist'
    elseif kind == 'qb' then
        return player.Functions.AddItem(g.name, g.amount) and true or false, 'the inventory is full or the item does not exist'
    elseif kind == 'esx' then
        if not player.canCarryItem(g.name, g.amount) then return false, 'the inventory is full' end
        player.addInventoryItem(g.name, g.amount)
        return true
    end
    return false, 'items need ox_inventory, Qbox, QBCore or ESX'
end

local warned = {}

--- Changes the owner made in Dock5 to purchases still waiting.
local function edits()
    local list = read('edits.json')
    if not list or #list == 0 then return end
    SaveResourceFile(RESOURCE, 'edits.json', '[]', -1)
    for _, edit in ipairs(list) do
        for i = #data.pending, 1, -1 do
            local entry = data.pending[i]
            if entry.key == edit.key then
                if not edit.give or #edit.give == 0 then
                    log(('cancelled by the owner: %s'):format(entry.key))
                    table.remove(data.pending, i)
                else
                    log(('changed by the owner: %s'):format(entry.key))
                    entry.give, entry.why = edit.give, nil
                end
            end
        end
    end
    save()
end

local function deliver(entry)
    local src = find(entry.player)
    if not src then return false end
    entry.playerName = GetPlayerName(src)
    local kind, player = character(src)
    if not player then return false end
    entry.give = entry.give or owed(entry.reward, entry.quantity)
    if not entry.give then
        entry.why = 'no reward with this name'
        if not warned[entry.key] then
            warned[entry.key] = true
            log(('no reward called %s. Add it on the Store page; the purchase is kept until then.'):format(entry.reward))
        end
        return false
    end
    for i = #entry.give, 1, -1 do
        local g = entry.give[i]
        local ran, ok, why = pcall(give, src, kind, player, g)
        if ran and ok then
            table.remove(entry.give, i)
            entry.got = entry.got or {}
            entry.got[#entry.got + 1] = g
            entry.why = nil
            save()
            log(('gave %sx %s to %s (%s)'):format(g.amount, g.name, GetPlayerName(src), entry.key))
        else
            entry.why = ('%s: %s'):format(g.name, ran and why or tostring(ok))
            if not warned[entry.key .. g.name] then
                warned[entry.key .. g.name] = true
                log(('could not give %s, will keep trying'):format(entry.why))
                save()
            end
        end
    end
    return #entry.give == 0
end

-- dock5_give {id} <reward> {transaction} {packageId} {purchaseQuantity}
RegisterCommand('dock5_give', function(source, args)
    -- Only the console, which is where Tebex runs commands. No player may.
    if source ~= 0 then return end
    local id, name, transaction, package = args[1], args[2], args[3], args[4] or ''
    if not id or not name or not transaction then
        return log('use: dock5_give <player fivem id> <reward> <transaction> [package] [quantity]')
    end
    local quantity = math.max(1, math.min(100, math.floor(tonumber(args[5]) or 1)))
    local key = ('%s:%s:%s'):format(transaction, name, package)
    if data.done[key] then return log(('already taken, skipped: %s'):format(key)) end
    data.done[key] = os.time()
    data.pending[#data.pending + 1] = { key = key, transaction = transaction, player = identifier(id), reward = name, quantity = quantity, give = owed(name, quantity) }
    save()
    log(('purchase saved: %s for %s'):format(name, identifier(id)))
end, true)

-- dock5_cancel {transaction}: for refunds and chargebacks, drops what was not handed over yet.
RegisterCommand('dock5_cancel', function(source, args)
    if source ~= 0 or not args[1] then return end
    for i = #data.pending, 1, -1 do
        if data.pending[i].transaction == args[1] then
            log(('cancelled: %s'):format(data.pending[i].key))
            table.remove(data.pending, i)
        end
    end
    save()
end, true)

RegisterCommand('dock5_pending', function(source)
    if source ~= 0 then return end
    log(('%d waiting'):format(#data.pending))
    for _, e in ipairs(data.pending) do log(('  %s for %s'):format(e.key, e.player)) end
end, true)

CreateThread(function()
    while true do
        Wait(10000)
        edits()
        for i = #data.pending, 1, -1 do
            local entry = data.pending[i]
            if entry and deliver(entry) then
                -- Looked up again: a refund may have removed entries while giving.
                for j = #data.pending, 1, -1 do
                    if data.pending[j] == entry then table.remove(data.pending, j) end
                end
                -- The last 50, for the Purchases list in Dock5.
                data.history[#data.history + 1] = { key = entry.key, reward = entry.reward, player = entry.player, playerName = entry.playerName, got = entry.got, at = os.time() }
                while #data.history > 50 do table.remove(data.history, 1) end
                save()
            end
        end
    end
end)
